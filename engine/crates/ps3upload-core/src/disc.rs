//! A PS3 game folder in disc layout (`PS3_GAME`, `PS3_EXTRA`, and friends).
//!
//! This reads what is needed to play, lists add-on packages separately, and knows which of the
//! disc's other trees are not part of the game.

use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::pkg::{self, Package};

const MAX_SFO: u64 = 1 << 20;
const MAX_SFX: u64 = 64 << 10;
const MAX_EXTRA_DEPTH: usize = 4;

#[derive(Debug, Error)]
pub enum GameFolderError {
    #[error("{0}: {1}")]
    Io(PathBuf, #[source] io::Error),
    #[error("Choose a PS3 game folder: the one that contains PS3_GAME, or PS3_GAME itself")]
    NotGame,
    #[error("The game's PARAM.SFO cannot be read: {0}")]
    BadSfo(String),
    #[error("This folder has no playable game (PARAM.SFO CATEGORY is {0})")]
    NotPlayable(String),
    #[error("This game has no valid TITLE_ID in PARAM.SFO")]
    NoTitleId,
    #[error("The game has no USRDIR/EBOOT.BIN")]
    NoEboot,
    #[error("The game has a link or odd file that cannot be put in a package: {0}")]
    OddEntry(String),
    #[error("The game has no normal files")]
    Empty,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EbootKind {
    Sce,
    Elf,
    Unknown,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Warning {
    NeedsHomeExecutable,
    LinksIgnored,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExtraPackage {
    pub path: PathBuf,
    /// From the game folder, with `/` between parts.
    pub rel: String,
    pub title: String,
    pub package_title: Option<String>,
    pub content_id: Option<String>,
    pub version: Option<String>,
    pub kind: ExtraKind,
    pub bytes: u64,
    pub readable: bool,
    /// The package contains an EBOOT.BIN, including one the safe unpacker leaves to the PS3.
    pub has_eboot: bool,
    /// That executable can start as a Game-menu entry without another patch.
    pub home_ready_eboot: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExtraKind {
    Update,
    Dlc,
    Game,
    Package,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Omitted {
    pub name: String,
    pub kind: OmittedKind,
    pub bytes: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OmittedKind {
    FirmwareUpdate,
    BonusVideos,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GameFolder {
    /// The disc root that holds `PS3_GAME` when there is one.
    pub root: PathBuf,
    /// The folder whose contents are the game (`.../PS3_GAME`).
    pub game_dir: PathBuf,
    pub title: String,
    pub title_id: String,
    pub version: Option<String>,
    pub category: String,
    pub content_id: String,
    pub bytes: u64,
    pub files: usize,
    pub dirs: usize,
    pub links: usize,
    pub eboot: EbootKind,
    pub eboot_flags: Option<u16>,
    pub eboot_app_type: Option<u32>,
    /// False for a disc executable that the PS3 will reject as a GameExec package (80029530).
    pub eboot_home_ready: bool,
    pub extras: Vec<ExtraPackage>,
    pub omitted: Vec<Omitted>,
    pub warnings: Vec<Warning>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PayloadFile {
    /// Below the game folder, with `/` between parts.
    pub rel: String,
    pub path: PathBuf,
    pub size: u64,
}

#[derive(Debug, Clone, Default)]
pub struct Payload {
    /// Parent folders first.
    pub dirs: Vec<String>,
    pub files: Vec<PayloadFile>,
    pub links: usize,
}

/// Files a computer leaves behind that a PS3 has no use for.
pub fn is_clutter(name: &str) -> bool {
    name.starts_with("._")
        || [".DS_Store", "Thumbs.db", "desktop.ini", ".Spotlight-V100", ".Trashes", ".fseventsd"]
            .contains(&name)
}

fn io_at(path: &Path, error: io::Error) -> GameFolderError {
    GameFolderError::Io(path.to_path_buf(), error)
}

fn read_small(path: &Path, most: u64) -> Result<Vec<u8>, io::Error> {
    let mut file = File::open(path)?;
    let mut out = Vec::new();
    file.by_ref().take(most + 1).read_to_end(&mut out)?;
    if out.len() as u64 > most {
        return Err(io::Error::other("the file is too large"));
    }
    Ok(out)
}

/// The game folder inside `source`: either `source/PS3_GAME` or `source` itself.
pub fn locate(source: &Path) -> Result<(PathBuf, PathBuf), GameFolderError> {
    let meta = fs::metadata(source).map_err(|e| io_at(source, e))?;
    if !meta.is_dir() {
        return Err(GameFolderError::NotGame);
    }
    let nested = source.join("PS3_GAME");
    let (root, game) = if nested.join("PARAM.SFO").is_file() {
        (source.to_path_buf(), nested)
    } else if source.join("PARAM.SFO").is_file() && source.join("USRDIR").is_dir() {
        let root = source.parent().unwrap_or(source).to_path_buf();
        (root, source.to_path_buf())
    } else {
        return Err(GameFolderError::NotGame);
    };
    Ok((root, game))
}

fn plain_title_id(raw: &str) -> Option<String> {
    let id = raw.trim().to_ascii_uppercase();
    (id.len() == 9 && id.bytes().all(|b| b.is_ascii_alphanumeric())).then_some(id)
}

fn content_id_for(sfo: &[u8], title_id: &str) -> String {
    if let Some(id) = pkg::sfo_text(sfo, "CONTENT_ID") {
        let ok = id.len() == 36
            && id.get(7..16) == Some(title_id)
            && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if ok {
            return id;
        }
    }
    format!("UP0001-{title_id}_00-0000000000000000")
}

pub fn payload(game_dir: &Path) -> Result<Payload, GameFolderError> {
    let mut out = Payload::default();
    let mut todo = vec![(game_dir.to_path_buf(), String::new())];
    while let Some((dir, prefix)) = todo.pop() {
        let mut entries = fs::read_dir(&dir)
            .map_err(|e| io_at(&dir, e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| io_at(&dir, e))?;
        entries.sort_by_key(fs::DirEntry::file_name);
        for entry in entries {
            let name = entry
                .file_name()
                .into_string()
                .map_err(|name| GameFolderError::OddEntry(name.to_string_lossy().into_owned()))?;
            if is_clutter(&name) {
                continue;
            }
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).map_err(|e| io_at(&path, e))?;
            let rel = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
            if meta.is_dir() {
                out.dirs.push(rel.clone());
                todo.push((path, rel));
            } else if meta.is_file() {
                out.files.push(PayloadFile { rel, path, size: meta.len() });
            } else {
                out.links += 1;
            }
        }
    }
    out.dirs.sort_by(|a, b| {
        a.bytes()
            .filter(|b| *b == b'/')
            .count()
            .cmp(&b.bytes().filter(|b| *b == b'/').count())
            .then_with(|| a.cmp(b))
    });
    out.files.sort_by(|a, b| a.rel.cmp(&b.rel));
    Ok(out)
}

fn dir_size(path: &Path) -> u64 {
    let mut total = 0u64;
    let mut todo = vec![path.to_path_buf()];
    while let Some(dir) = todo.pop() {
        let Ok(entries) = fs::read_dir(dir) else { continue };
        for entry in entries.flatten() {
            let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
            if meta.is_dir() {
                todo.push(entry.path());
            } else if meta.is_file() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

fn sfx_title(path: &Path) -> Option<String> {
    let text = String::from_utf8(read_small(path, MAX_SFX).ok()?).ok()?;
    for param in text.split("<param").skip(1) {
        let head = param.split('>').next()?;
        if !head.contains("key=\"TITLE\"") && !head.contains("key='TITLE'") {
            continue;
        }
        let body = param.split_once('>')?.1.split("</param>").next()?;
        let title = body.split_whitespace().collect::<Vec<_>>().join(" ");
        if !title.is_empty() {
            return Some(title);
        }
    }
    None
}

fn extra_kind(title: &str, package: Option<&Package>, title_id: &str) -> ExtraKind {
    let lower = title.to_ascii_lowercase();
    if lower.contains("update") || lower.contains("patch") {
        ExtraKind::Update
    } else if lower.contains("dlc") {
        ExtraKind::Dlc
    } else if package.is_some_and(|p| p.folder == title_id && p.content_type == 5) {
        ExtraKind::Game
    } else {
        ExtraKind::Package
    }
}

fn scan_extras(root: &Path, title_id: &str) -> Vec<ExtraPackage> {
    let extras_root = root.join("PS3_EXTRA");
    if !extras_root.is_dir() {
        return Vec::new();
    }
    let mut found = Vec::new();
    let mut todo = vec![(extras_root.clone(), 0usize)];
    while let Some((dir, depth)) = todo.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(fs::DirEntry::file_name);
        for entry in entries {
            let name = entry.file_name().to_string_lossy().into_owned();
            if is_clutter(&name) || name.starts_with('.') {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else { continue };
            if meta.is_dir() && depth < MAX_EXTRA_DEPTH {
                todo.push((path, depth + 1));
                continue;
            }
            if !meta.is_file() || !name.to_ascii_lowercase().ends_with(".pkg") {
                continue;
            }
            let package = File::open(&path).ok().and_then(|mut f| Package::read(&mut f).ok());
            let sfx = path.parent().map(|p| p.join("PARAM.SFX")).and_then(|p| sfx_title(&p));
            let title =
                sfx.or_else(|| package.as_ref().map(|p| p.title.clone())).unwrap_or_else(|| {
                    path.file_stem().and_then(|s| s.to_str()).unwrap_or("PS3 package").to_string()
                });
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .components()
                .map(|c| c.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            let has_eboot = package.as_ref().is_some_and(|p| p.eboot.is_some());
            let home_ready_eboot = package.as_ref().is_some_and(|p| {
                p.eboot.is_some_and(|e| {
                    e.app_type == Some(8)
                        || p.sfo.as_deref().and_then(|s| pkg::sfo_text(s, "CATEGORY")).as_deref()
                            == Some("HG")
                })
            });
            found.push(ExtraPackage {
                path,
                rel,
                title: title.clone(),
                package_title: package.as_ref().map(|p| p.title.clone()),
                content_id: package.as_ref().map(|p| p.content_id.clone()),
                version: package.as_ref().and_then(|p| {
                    p.sfo.as_deref().and_then(|s| {
                        pkg::sfo_text(s, "APP_VER").or_else(|| pkg::sfo_text(s, "VERSION"))
                    })
                }),
                kind: extra_kind(&title, package.as_ref(), title_id),
                bytes: meta.len(),
                readable: package.is_some(),
                has_eboot,
                home_ready_eboot,
            });
        }
    }
    found.sort_by(|a, b| a.rel.cmp(&b.rel));
    found
}

/// Read a disc-layout game folder.
pub fn inspect(source: &Path) -> Result<GameFolder, GameFolderError> {
    let (root, game_dir) = locate(source)?;
    let sfo_path = game_dir.join("PARAM.SFO");
    let sfo = read_small(&sfo_path, MAX_SFO).map_err(|e| io_at(&sfo_path, e))?;
    if !sfo.starts_with(b"\0PSF") {
        return Err(GameFolderError::BadSfo("it does not start with PSF".into()));
    }
    let title = pkg::sfo_text(&sfo, "TITLE").unwrap_or_else(|| "PS3 game".into());
    let title_id = pkg::sfo_text(&sfo, "TITLE_ID")
        .and_then(|id| plain_title_id(&id))
        .ok_or(GameFolderError::NoTitleId)?;
    let category = pkg::sfo_text(&sfo, "CATEGORY").unwrap_or_default();
    if !matches!(category.as_str(), "DG" | "HG") {
        return Err(GameFolderError::NotPlayable(if category.is_empty() {
            "missing".into()
        } else {
            category
        }));
    }
    let eboot_path = game_dir.join("USRDIR/EBOOT.BIN");
    let mut prefix = Vec::with_capacity(1024);
    File::open(&eboot_path)
        .and_then(|f| f.take(1024).read_to_end(&mut prefix).map(|_| ()))
        .map_err(|_| GameFolderError::NoEboot)?;
    let eboot = match prefix.get(..4) {
        Some(b"SCE\0") => EbootKind::Sce,
        Some(b"\x7fELF") => EbootKind::Elf,
        _ => EbootKind::Unknown,
    };
    let executable = pkg::executable_info(&prefix);
    let eboot_home_ready = pkg::executable_is_home_ready(&category, &prefix);
    let files = payload(&game_dir)?;
    if files.files.is_empty() {
        return Err(GameFolderError::Empty);
    }
    let bytes = files.files.iter().map(|f| f.size).sum();
    let mut warnings = Vec::new();
    if !eboot_home_ready {
        warnings.push(Warning::NeedsHomeExecutable);
    }
    if files.links > 0 {
        warnings.push(Warning::LinksIgnored);
    }
    let mut omitted = Vec::new();
    for (name, kind) in
        [("PS3_UPDATE", OmittedKind::FirmwareUpdate), ("PS3_CONTENT", OmittedKind::BonusVideos)]
    {
        let path = root.join(name);
        if path.is_dir() {
            omitted.push(Omitted { name: name.into(), kind, bytes: dir_size(&path) });
        }
    }
    let content_id = content_id_for(&sfo, &title_id);
    let extras = scan_extras(&root, &title_id);
    Ok(GameFolder {
        root,
        game_dir,
        title,
        content_id,
        title_id,
        version: pkg::sfo_text(&sfo, "APP_VER").or_else(|| pkg::sfo_text(&sfo, "VERSION")),
        category,
        bytes,
        files: files.files.len(),
        dirs: files.dirs.len(),
        links: files.links,
        eboot,
        eboot_flags: executable.and_then(|e| e.flags),
        eboot_app_type: executable.and_then(|e| e.app_type),
        eboot_home_ready,
        extras,
        omitted,
        warnings,
    })
}

fn sfo_value(sfo: &[u8], key: &str) -> Option<(usize, usize, usize)> {
    let le32 = |at: usize| -> Option<usize> {
        Some(u32::from_le_bytes(sfo.get(at..at + 4)?.try_into().ok()?) as usize)
    };
    if !sfo.starts_with(b"\0PSF") {
        return None;
    }
    let (keys, values, count) = (le32(8)?, le32(12)?, le32(16)?);
    for i in 0..count.min(256) {
        let row = 20 + i * 16;
        let name_at =
            keys.checked_add(u16::from_le_bytes(sfo.get(row..row + 2)?.try_into().ok()?) as usize)?;
        let name = sfo.get(name_at..)?.split(|b| *b == 0).next()?;
        if name == key.as_bytes() {
            let length = le32(row + 4)?;
            let most = le32(row + 8)?;
            let at = values.checked_add(le32(row + 12)?)?;
            if at.checked_add(length)? <= sfo.len() {
                return Some((at, length, most));
            }
        }
    }
    None
}

/// The SFO used by an installed, home-menu game. Disc games say `DG`; a GameExec package needs `HG`.
/// The source SFO is never changed.
pub fn home_ready_sfo(sfo: &[u8]) -> Result<Vec<u8>, GameFolderError> {
    as_home_game(sfo, b"DG")
}

/// The SFO of an update or add-on (`GD`) for a game that was copied into the Game menu: it goes into the
/// game's own folder, and as `GD` it would make the PS3 take the game for data and hide it.
pub fn home_addon_sfo(sfo: &[u8]) -> Result<Vec<u8>, GameFolderError> {
    as_home_game(sfo, b"GD")
}

fn as_home_game(sfo: &[u8], from: &[u8]) -> Result<Vec<u8>, GameFolderError> {
    let (at, length, most) = sfo_value(sfo, "CATEGORY")
        .ok_or_else(|| GameFolderError::BadSfo("it has no CATEGORY".into()))?;
    let value = &sfo[at..at + length];
    let text = value.split(|b| *b == 0).next().unwrap_or_default();
    if text == b"HG" {
        return Ok(sfo.to_vec());
    }
    if text != from {
        return Err(GameFolderError::NotPlayable(String::from_utf8_lossy(text).into_owned()));
    }
    if length < 2 || most < 2 {
        return Err(GameFolderError::BadSfo("CATEGORY has no room for HG".into()));
    }
    let mut out = sfo.to_vec();
    out[at..at + 2].copy_from_slice(b"HG");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sfo(category: &str) -> Vec<u8> {
        let entries = [
            ("CATEGORY", category.as_bytes()),
            ("TITLE", b"My Game"),
            ("TITLE_ID", b"TEST00001"),
            ("VERSION", b"01.02"),
        ];
        let (mut rows, mut keys, mut values) = (Vec::new(), Vec::new(), Vec::new());
        for (key, value) in entries {
            rows.extend_from_slice(&(keys.len() as u16).to_le_bytes());
            rows.extend_from_slice(&[4, 2]);
            let size = value.len() as u32 + 1;
            rows.extend_from_slice(&size.to_le_bytes());
            rows.extend_from_slice(&size.to_le_bytes());
            rows.extend_from_slice(&(values.len() as u32).to_le_bytes());
            keys.extend_from_slice(key.as_bytes());
            keys.push(0);
            values.extend_from_slice(value);
            values.push(0);
        }
        let keys_at = 20 + rows.len() as u32;
        let values_at = keys_at + keys.len() as u32;
        let mut out = b"\0PSF\x01\x01\0\0".to_vec();
        for n in [keys_at, values_at, 4] {
            out.extend_from_slice(&n.to_le_bytes());
        }
        out.extend(rows);
        out.extend(keys);
        out.extend(values);
        out
    }

    fn sce(app_type: u32, flags: u16) -> Vec<u8> {
        let mut out = vec![0u8; 0x90];
        out[..4].copy_from_slice(b"SCE\0");
        out[4..8].copy_from_slice(&2u32.to_be_bytes());
        out[8..10].copy_from_slice(&flags.to_be_bytes());
        out[10..12].copy_from_slice(&1u16.to_be_bytes());
        out[40..48].copy_from_slice(&0x70u64.to_be_bytes());
        out[0x70 + 12..0x70 + 16].copy_from_slice(&app_type.to_be_bytes());
        out
    }

    fn game(category: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let game = dir.path().join("PS3_GAME");
        fs::create_dir_all(game.join("USRDIR/data")).unwrap();
        fs::write(game.join("PARAM.SFO"), sfo(category)).unwrap();
        fs::write(game.join("USRDIR/EBOOT.BIN"), sce(4, 0x1c)).unwrap();
        fs::write(game.join("USRDIR/data/a.bin"), b"hello").unwrap();
        fs::write(game.join("USRDIR/.DS_Store"), b"junk").unwrap();
        fs::create_dir_all(dir.path().join("PS3_UPDATE/PS3")).unwrap();
        fs::write(dir.path().join("PS3_UPDATE/PS3/PS3UPDAT.PUP"), vec![1u8; 100]).unwrap();
        fs::create_dir_all(dir.path().join("PS3_CONTENT/VIDEODIR")).unwrap();
        fs::write(dir.path().join("PS3_CONTENT/VIDEODIR/a.mp4"), vec![2u8; 200]).unwrap();
        dir
    }

    #[test]
    fn finds_the_game_and_separates_the_rest() {
        let dir = game("DG");
        let extra = dir.path().join("PS3_EXTRA/D001");
        fs::create_dir_all(&extra).unwrap();
        fs::write(
            extra.join("PARAM.SFX"),
            b"<paramsfo><param key=\"TITLE\" fmt=\"utf8\">Unlock ALL DLC's</param></paramsfo>",
        )
        .unwrap();
        fs::write(
            extra.join("DATA000.PKG"),
            pkg::write("UP0001-TEST00001_00-0000000000000000", 4, &[("PARAM.SFO", &sfo("GD"))]),
        )
        .unwrap();
        let patch = dir.path().join("PS3_EXTRA/D004");
        fs::create_dir_all(&patch).unwrap();
        fs::write(
            patch.join("PARAM.SFX"),
            b"<paramsfo><param key=\"TITLE\">Executable for CFW</param></paramsfo>",
        )
        .unwrap();
        fs::write(
            patch.join("DATA000.PKG"),
            pkg::write(
                "CUSTOM-INSTALLER_00-0000000000000000",
                9,
                &[("../../dev_hdd0/game/TEST00001/USRDIR/EBOOT.BIN", &sce(8, 0x8000))],
            ),
        )
        .unwrap();
        let found = inspect(&dir.path().join("PS3_GAME")).unwrap();
        assert_eq!((found.title_id.as_str(), found.category.as_str()), ("TEST00001", "DG"));
        assert_eq!(found.eboot, EbootKind::Sce);
        assert_eq!(found.eboot_app_type, Some(4));
        assert!(!found.eboot_home_ready);
        assert!(found.warnings.contains(&Warning::NeedsHomeExecutable));
        assert_eq!(found.files, 3); // PARAM.SFO, EBOOT.BIN, data/a.bin; .DS_Store left out
        assert_eq!(found.extras.len(), 2);
        assert_eq!(found.extras[0].kind, ExtraKind::Dlc);
        assert_eq!(found.extras[0].title, "Unlock ALL DLC's");
        assert!(found.extras[0].readable);
        assert!(!found.extras[0].has_eboot);
        assert_eq!(found.extras[1].kind, ExtraKind::Package);
        assert!(found.extras[1].readable);
        assert!(found.extras[1].has_eboot);
        assert!(found.extras[1].home_ready_eboot);
        assert_eq!(
            found.omitted.iter().map(|o| (o.name.as_str(), o.bytes)).collect::<Vec<_>>(),
            [("PS3_UPDATE", 100), ("PS3_CONTENT", 200),]
        );
    }

    #[test]
    fn patches_only_the_copy_of_the_category() {
        let raw = sfo("DG");
        let patched = home_ready_sfo(&raw).unwrap();
        assert_eq!(pkg::sfo_text(&raw, "CATEGORY").as_deref(), Some("DG"));
        assert_eq!(pkg::sfo_text(&patched, "CATEGORY").as_deref(), Some("HG"));
        assert_eq!(patched.len(), raw.len());
        assert_eq!(home_ready_sfo(&patched).unwrap(), patched);
        assert!(home_ready_sfo(&sfo("GD")).is_err());
        assert!(home_ready_sfo(b"not an sfo").is_err());
        assert_eq!(home_addon_sfo(&sfo("GD")).unwrap(), sfo("HG"));
        assert!(home_addon_sfo(&sfo("DG")).is_err());
    }

    #[test]
    fn knows_whether_an_executable_can_run_from_the_menu() {
        assert!(!pkg::executable_is_home_ready("DG", &sce(4, 0x1c)));
        assert!(pkg::executable_is_home_ready("DG", &sce(8, 0x8000)));
        assert!(pkg::executable_is_home_ready("HG", &sce(4, 1)));
        assert!(!pkg::executable_is_home_ready("DG", b"not an executable"));
    }

    #[test]
    fn refuses_things_that_cannot_be_a_package() {
        let dir = tempfile::tempdir().unwrap();
        assert!(matches!(inspect(dir.path()), Err(GameFolderError::NotGame)));
        let dir = game("GD");
        assert!(matches!(inspect(dir.path()), Err(GameFolderError::NotPlayable(_))));
        let dir = game("DG");
        fs::remove_file(dir.path().join("PS3_GAME/USRDIR/EBOOT.BIN")).unwrap();
        assert!(matches!(inspect(dir.path()), Err(GameFolderError::NoEboot)));
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_links() {
        let dir = game("DG");
        std::os::unix::fs::symlink("/etc", dir.path().join("PS3_GAME/USRDIR/link")).unwrap();
        let found = inspect(dir.path()).unwrap();
        assert_eq!(found.links, 1);
        assert!(found.warnings.contains(&Warning::LinksIgnored));
    }
}
