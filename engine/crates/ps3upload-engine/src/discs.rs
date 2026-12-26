//! Disc images on the PS3's drives, and here.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use ps3upload_core::ftp::{Entry, Ftp, FtpError};
use ps3upload_core::iso::{self, Bytes, Info, System};
use ps3upload_core::paths;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use crate::store;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Disc {
    /// What is loaded: the image, or the first part of it.
    pub path: String,
    /// Its name without the ending.
    pub name: String,
    pub system: System,
    pub size: u64,
    pub modified: String,
    /// All files of it: the parts, and the .cue.
    pub files: Vec<String>,
}

/// The number of a part: `x.iso.3`.
fn part_of(name: &str) -> Option<(&str, u32)> {
    let (stem, number) = name.rsplit_once('.')?;
    let ends = stem.to_ascii_lowercase().ends_with(".iso");
    (ends && number.len() <= 2).then(|| number.parse().ok()).flatten().map(|n| (stem, n))
}

/// The disc images among the files of one folder.
fn among(folder: &str, system: System, entries: &[Entry]) -> Vec<Disc> {
    let files: Vec<&Entry> = entries.iter().filter(|e| !e.dir).collect();
    let mut discs = Vec::new();
    for file in &files {
        let lower = file.name.to_ascii_lowercase();
        let mut parts = vec![*file];
        let stem = if let Some((stem, number)) = part_of(&file.name) {
            if number != 0 {
                continue;
            }
            for next in 1..32 {
                let Some(part) = files.iter().find(|f| f.name == format!("{stem}.{next}")) else {
                    break;
                };
                parts.push(part);
            }
            &stem[..stem.len() - 4]
        } else {
            let endings: &[&str] = match system {
                System::Ps1 | System::Ps2 => &[".iso", ".bin", ".img", ".mdf"],
                _ => &[".iso"],
            };
            let Some(ending) = endings.iter().find(|e| lower.ends_with(**e)) else { continue };
            &file.name[..file.name.len() - ending.len()]
        };
        let size = parts.iter().map(|p| p.size).sum();
        let cue = files.iter().find(|f| f.name.eq_ignore_ascii_case(&format!("{stem}.cue")));
        discs.push(Disc {
            path: paths::join(folder, &file.name),
            name: stem.to_string(),
            system,
            size,
            modified: file.modified.clone(),
            files: parts.iter().chain(cue).map(|p| paths::join(folder, &p.name)).collect(),
        });
    }
    discs
}

/// Looks into the folders for disc images of every drive, and one folder deeper.
pub async fn list(ftp: &mut Ftp) -> Result<Vec<Disc>, FtpError> {
    let root = ftp.list("/").await?.map(|l| l.entries).unwrap_or_default();
    let mut discs = Vec::new();
    for drive in root.iter().filter(|e| e.dir) {
        let drive = format!("/{}", drive.name);
        if paths::check_change(&format!("{drive}/x")).is_err() {
            continue;
        }
        let top = ftp.list(&drive).await?.map(|l| l.entries).unwrap_or_default();
        for system in System::ALL {
            let is_it = |e: &&Entry| e.dir && e.name.eq_ignore_ascii_case(system.folder());
            let Some(folder) = top.iter().find(is_it) else { continue };
            let folder = paths::join(&drive, &folder.name);
            let entries = ftp.list(&folder).await?.map(|l| l.entries).unwrap_or_default();
            discs.extend(among(&folder, system, &entries));
            for deeper in entries.iter().filter(|e| e.dir) {
                let folder = paths::join(&folder, &deeper.name);
                let entries = ftp.list(&folder).await?.map(|l| l.entries).unwrap_or_default();
                discs.extend(among(&folder, system, &entries));
            }
        }
    }
    discs.sort_by_cached_key(|d| (d.name.to_lowercase(), d.path.clone()));
    Ok(discs)
}

/// The kind of disc a path on the PS3 is, by its folder. `None`: it is not in one of ours.
pub fn system_of(path: &str) -> Option<System> {
    let mut parts = path.split('/').skip(2);
    let folder = parts.next()?;
    let depth = parts.count();
    let found = System::ALL.into_iter().find(|s| s.folder().eq_ignore_ascii_case(folder));
    found.filter(|_| depth == 1 || depth == 2)
}

struct There<'a> {
    ftp: &'a mut Ftp,
    path: &'a str,
}

impl Bytes for There<'_> {
    async fn read(&mut self, at: u64, length: usize) -> io::Result<Vec<u8>> {
        self.ftp.part(self.path, at, length).await.map_err(io::Error::other)
    }
}

struct Here(tokio::fs::File);

impl Bytes for Here {
    async fn read(&mut self, at: u64, length: usize) -> io::Result<Vec<u8>> {
        self.0.seek(io::SeekFrom::Start(at)).await?;
        let mut all = Vec::new();
        (&mut self.0).take(length as u64).read_to_end(&mut all).await?;
        Ok(all)
    }
}

/// A disc image on this computer; `None`: it is none.
pub async fn look_here(path: &Path) -> io::Result<Option<Info>> {
    iso::look(&mut Here(tokio::fs::File::open(path).await?)).await
}

// ---- what was found out, kept -------------------------------------------------------------------

#[derive(Default, Serialize, Deserialize)]
struct Known(HashMap<String, Info>);

static KNOWN: Mutex<Option<Known>> = Mutex::new(None);

fn folder() -> PathBuf {
    store::default_dir().join("discs")
}

/// The same image on another PS3 or drive is the same.
fn key(path: &str, size: u64, modified: &str) -> String {
    format!("{} {size} {modified}", paths::name(path))
}

fn picture_file(key: &str) -> PathBuf {
    use std::hash::Hasher;
    let mut hash = twox_hash::XxHash64::with_seed(0);
    hash.write(key.as_bytes());
    folder().join(format!("{:016x}.png", hash.finish()))
}

fn known<T>(with: impl FnOnce(&mut Known) -> T) -> T {
    let mut all = KNOWN.lock().unwrap();
    with(all.get_or_insert_with(|| store::load(&folder().join("known.json")).unwrap_or_default()))
}

/// Title, picture and so on of an image on the PS3. Read from it once.
pub async fn look_there(
    ftp: &mut Ftp,
    path: &str,
    size: u64,
    modified: &str,
) -> Result<Info, FtpError> {
    let key = key(path, size, modified);
    if let Some(info) = known(|k| k.0.get(&key).cloned()) {
        return Ok(info);
    }
    let info = iso::look(&mut There { ftp, path }).await?.unwrap_or_default();
    let _ = std::fs::create_dir_all(folder());
    if let Some(picture) = &info.picture {
        let _ = std::fs::write(picture_file(&key), picture);
    }
    known(|k| {
        if k.0.len() > 5000 {
            k.0.clear();
        }
        k.0.insert(key, info.clone());
        let _ = store::save(&folder().join("known.json"), k, false);
    });
    Ok(info)
}

/// The picture of an image that was looked at.
pub fn picture(path: &str, size: u64, modified: &str) -> Option<Vec<u8>> {
    std::fs::read(picture_file(&key(path, size, modified))).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_images_with_their_parts() {
        let entry =
            |name: &str, size| Entry { name: name.into(), dir: false, size, modified: "1".into() };
        let files = [
            "b.ISO",
            "big.iso.1",
            "big.iso.0",
            "big.iso.2",
            "big.iso.4",
            "cd.bin",
            "CD.CUE",
            "note.txt",
            "x.iso.ps3up1-1",
        ];
        let entries: Vec<Entry> = files.iter().map(|n| entry(n, 10)).collect();
        let found = among("/dev_usb000/PS3ISO", System::Ps3, &entries);
        let short: Vec<_> =
            found.iter().map(|d| (d.name.as_str(), d.size, d.files.len())).collect();
        assert_eq!(short, [("b", 10, 1), ("big", 30, 3)]);
        assert_eq!(found[1].path, "/dev_usb000/PS3ISO/big.iso.0");
        let found = among("/dev_hdd0/PSXISO", System::Ps1, &entries[5..8]);
        assert_eq!((found.len(), found[0].name.as_str()), (1, "cd"));
        assert_eq!(found[0].files, ["/dev_hdd0/PSXISO/cd.bin", "/dev_hdd0/PSXISO/CD.CUE"]);
    }

    #[test]
    fn only_from_the_folders_for_them() {
        assert_eq!(system_of("/dev_hdd0/PS3ISO/a.iso"), Some(System::Ps3));
        assert_eq!(system_of("/dev_usb000/psxiso/a/a.bin"), Some(System::Ps1));
        for no in [
            "/dev_hdd0/game/x/PS3ISO/a",
            "/dev_hdd0/PS3ISO",
            "/PS3ISO/a.iso",
            "/",
            "",
            "/dev_hdd0/PS3ISO/a/b/c",
        ] {
            assert_eq!(system_of(no), None, "{no}");
        }
    }
}
