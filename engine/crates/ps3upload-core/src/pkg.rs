//! PS3 packages (`.pkg`): what is in one, and its files in the clear, read piece by piece so that a
//! large package never has to be unpacked on this computer.
//!
//! Also writes the two things that make the PS3 list a game whose files were put there by us: a tiny
//! package with only its description, and the install task that offers it in Package Manager. How that
//! works was learned from PKG Manager for PS3 (https://github.com/HunterBowTen/ps3-pkg-manager, GPL-3.0),
//! and the task's fixed bytes are the ones it and PKGi use.

use std::fs::{self, File as StdFile, OpenOptions};
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use aes::cipher::{Block, BlockCipherEncrypt, KeyInit};
use aes::Aes128;
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use thiserror::Error;

use crate::disc::{self, GameFolder};

const MAGIC: &[u8; 4] = b"\x7fPKG";
/// The key of every retail PS3 package; it is in the open SDK too (PSL1GHT, tools/geohot).
const RETAIL_KEY: [u8; 16] = [
    0x2E, 0x7B, 0x71, 0xD7, 0xC9, 0xC9, 0xA1, 0x4E, 0xA3, 0x22, 0x1F, 0x18, 0x88, 0x28, 0xB8, 0xF8,
];
const MAX_FILES: u32 = 200_000;
const MAX_NAME: u32 = 1024;

#[derive(Debug, Error)]
pub enum PkgError {
    #[error("This package cannot be read: {0}")]
    Io(#[from] io::Error),
    #[error("This is not a PS3 package, or it is damaged: {0}")]
    Bad(&'static str),
}

fn bad<T>(why: &'static str) -> Result<T, PkgError> {
    Err(PkgError::Bad(why))
}

/// Takes the encryption off any piece of a package's data.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Cipher {
    pub debug: bool,
    /// The header's digest (debug packages) or start value (retail ones).
    pub seed: [u8; 16],
}

impl Cipher {
    /// `at` is where `data` starts, counted from the start of the package's data.
    pub fn apply(&self, at: u64, data: &mut [u8]) {
        let aes = Aes128::new(&RETAIL_KEY.into());
        let start = u128::from_be_bytes(self.seed);
        let (mut block, mut skip) = (at / 16, (at % 16) as usize);
        let mut rest = data;
        while !rest.is_empty() {
            let key: [u8; 16] = if self.debug {
                debug_block(&self.seed, block)
            } else {
                let counter = start.wrapping_add(u128::from(block)).to_be_bytes();
                let mut b: Block<Aes128> = counter.into();
                aes.encrypt_block(&mut b);
                b.into()
            };
            let n = rest.len().min(16 - skip);
            let (now, later) = rest.split_at_mut(n);
            now.iter_mut().zip(&key[skip..]).for_each(|(b, k)| *b ^= k);
            (rest, skip, block) = (later, 0, block.wrapping_add(1));
        }
    }
}

/// One block of the debug packages' key stream.
fn debug_block(seed: &[u8; 16], block: u64) -> [u8; 16] {
    let mut input = [0u8; 64];
    input[..8].copy_from_slice(&seed[..8]);
    input[8..16].copy_from_slice(&seed[..8]);
    input[16..24].copy_from_slice(&seed[8..]);
    input[24..32].copy_from_slice(&seed[8..]);
    input[56..].copy_from_slice(&block.to_be_bytes());
    Sha1::digest(input)[..16].try_into().unwrap()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    pub name: String,
    pub folder: bool,
    /// Counted from the start of the package's data.
    pub at: u64,
    pub size: u64,
    /// Replaces a file that is there already.
    pub overwrite: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExecutableInfo {
    pub flags: Option<u16>,
    /// The SELF application type: 8 is NPDRM-formatted, 4 is a signed CEX application.
    pub app_type: Option<u32>,
}

/// Read the header of a PS3 executable. `bytes` may be just the start of the file.
pub fn executable_info(bytes: &[u8]) -> Option<ExecutableInfo> {
    if bytes.starts_with(b"\x7fELF") {
        return Some(ExecutableInfo { flags: None, app_type: None });
    }
    if !bytes.starts_with(b"SCE\0") {
        return None;
    }
    let flags = bytes.get(8..10).map(|v| u16::from_be_bytes(v.try_into().unwrap()));
    let app_type = bytes.get(40..48).and_then(|v| {
        let at = usize::try_from(u64::from_be_bytes(v.try_into().ok()?)).ok()?;
        bytes.get(at.checked_add(12)?..at.checked_add(16)?).map(be32_slice)
    });
    Some(ExecutableInfo { flags, app_type })
}

fn be32_slice(bytes: &[u8]) -> u32 {
    u32::from_be_bytes(bytes.try_into().unwrap())
}

/// Whether this executable can start as an installed Game-menu entry. A PSN/homebrew (`HG`)
/// executable can; a disc (`DG`) executable must already be NPDRM-formatted (SELF application
/// type 8). Disc CEX executables are mounted with a disc, not launched from a GameExec package.
pub fn executable_is_home_ready(category: &str, bytes: &[u8]) -> bool {
    match executable_info(bytes) {
        Some(ExecutableInfo { app_type: Some(8), .. }) => true,
        Some(_) => category == "HG",
        None => false,
    }
}

#[derive(Debug, Clone)]
pub struct Package {
    pub content_id: String,
    pub content_type: u32,
    /// The folder in `/dev_hdd0/game`.
    pub folder: String,
    pub data_at: u64,
    pub cipher: Cipher,
    pub items: Vec<Item>,
    /// From PARAM.SFO; the content ID when there is none.
    pub title: String,
    pub sfo: Option<Vec<u8>>,
    pub icon: Option<Vec<u8>>,
    /// An EBOOT.BIN anywhere in the package, including one the safe unpacker leaves to the PS3.
    pub eboot: Option<ExecutableInfo>,
    /// Why PS3Upload cannot unpack it itself, so that the PS3's own installer must.
    pub only_by_ps3: Option<&'static str>,
}

fn be16(b: &[u8], at: usize) -> u16 {
    u16::from_be_bytes(b[at..at + 2].try_into().unwrap())
}
fn be32(b: &[u8], at: usize) -> u32 {
    u32::from_be_bytes(b[at..at + 4].try_into().unwrap())
}
fn be64(b: &[u8], at: usize) -> u64 {
    u64::from_be_bytes(b[at..at + 8].try_into().unwrap())
}

fn is_plain(text: &str, longest: usize) -> bool {
    let fits = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    !text.is_empty() && text.len() <= longest && text.chars().all(fits)
}

/// A name inside a package that stays inside the game's folder and that the PS3 can use.
fn is_safe_name(name: &str) -> bool {
    !name.contains('\\')
        && !name.chars().any(char::is_control)
        && name.split('/').all(|part| !part.is_empty() && part != "." && part != "..")
}

impl Package {
    pub fn read(file: &mut (impl Read + Seek)) -> Result<Self, PkgError> {
        let length = file.seek(SeekFrom::End(0))?;
        let mut head = [0u8; 0x80];
        file.seek(SeekFrom::Start(0))?;
        file.read_exact(&mut head)?;
        if &head[..4] != MAGIC {
            return bad("wrong start");
        }
        if be16(&head, 6) != 1 {
            return bad("it is for another console");
        }
        let (data_at, data_size) = (be64(&head, 0x20), be64(&head, 0x28));
        if data_at.checked_add(data_size).is_none_or(|end| end > length) {
            return bad("its end is missing");
        }
        let id = head[0x30..0x60].split(|b| *b == 0).next().unwrap_or_default();
        let content_id = String::from_utf8_lossy(id).into_owned();
        if !is_plain(&content_id, 0x30) {
            return bad("no content ID");
        }
        let debug = be16(&head, 4) & 0x8000 == 0;
        let seed = head[if debug { 0x60..0x70 } else { 0x70..0x80 }].try_into().unwrap();
        let cipher = Cipher { debug, seed };

        let (content_type, install_folder) = metadata(file, &head, data_at)?;
        let from_id = content_id.get(7..16).unwrap_or_default().to_string();
        let folder = install_folder.filter(|f| is_plain(f, 32)).unwrap_or(from_id);

        let count = be32(&head, 0x14);
        if count > MAX_FILES || u64::from(count) * 32 > data_size {
            return bad("impossible number of files");
        }
        let mut piece = |at: u64, size: usize| -> Result<Vec<u8>, PkgError> {
            if at.checked_add(size as u64).is_none_or(|end| end > data_size) {
                return bad("a file lies outside of it");
            }
            let mut out = vec![0; size];
            file.seek(SeekFrom::Start(data_at + at))?;
            file.read_exact(&mut out)?;
            cipher.apply(at, &mut out);
            Ok(out)
        };
        let table = piece(0, count as usize * 32)?;
        let mut items = Vec::with_capacity(count as usize);
        let mut only_by_ps3 = None;
        let mut eboot_span = None;
        for row in table.as_chunks::<32>().0 {
            let (name_at, name_size) = (be32(row, 0), be32(row, 4));
            let (at, size, flags) = (be64(row, 8), be64(row, 16), be32(row, 24));
            if name_size > MAX_NAME {
                return bad("impossible file name");
            }
            let name = piece(u64::from(name_at), name_size as usize)?;
            let name =
                String::from_utf8(name).map_err(|_| PkgError::Bad("unreadable file name"))?;
            let name = name.trim_end_matches(['\0', '/']).to_string();
            let folder = matches!(flags & 0xFF, 0x04 | 0x12);
            let upper = name.to_ascii_uppercase();
            if !folder
                && (upper == "USRDIR/EBOOT.BIN"
                    || upper.ends_with("/USRDIR/EBOOT.BIN")
                    || upper.ends_with("/EBOOT.BIN"))
            {
                eboot_span = Some((at, size.min(1024)));
            }
            if flags & 0x1000_0000 != 0 {
                only_by_ps3 = Some("it holds PSP files");
            }
            if !is_safe_name(&name) {
                only_by_ps3 = Some("it has files outside of its folder");
                continue;
            }
            if !folder && at.checked_add(size).is_none_or(|end| end > data_size) {
                return bad("a file lies outside of it");
            }
            let size = if folder { 0 } else { size };
            items.push(Item { name, folder, at, size, overwrite: flags & 0x8000_0000 != 0 });
        }
        // Games, their updates and add-ons, homebrew. Themes, avatars and the like go elsewhere.
        if !matches!(content_type, 0x04..=0x07 | 0x0F | 0x10 | 0x14) {
            only_by_ps3 = Some("it is not a game or an app");
        } else if !is_plain(&folder, 32) {
            only_by_ps3 = Some("its folder is not known");
        } else if !items.iter().any(|i| !i.folder) {
            only_by_ps3 = Some("it has no files");
        }
        let mut small = |name: &str, most: u64| {
            let item = items.iter().find(|i| i.name == name && !i.folder && i.size <= most)?;
            piece(item.at, item.size as usize).ok()
        };
        let (sfo, icon) = (small("PARAM.SFO", 1 << 20), small("ICON0.PNG", 4 << 20));
        let eboot = eboot_span.and_then(|(at, size)| {
            piece(at, size as usize).ok().and_then(|bytes| executable_info(&bytes))
        });
        let title = sfo.as_deref().and_then(|s| sfo_text(s, "TITLE"));
        let title = title.unwrap_or_else(|| content_id.clone()).replace(['\n', '\r', '"'], " ");
        Ok(Self {
            content_id,
            content_type,
            folder,
            data_at,
            cipher,
            items,
            title,
            sfo,
            icon,
            eboot,
            only_by_ps3,
        })
    }
}

/// The content type and the install folder, when the package says them.
fn metadata(
    file: &mut (impl Read + Seek),
    head: &[u8; 0x80],
    data_at: u64,
) -> Result<(u32, Option<String>), PkgError> {
    let (at, count) = (u64::from(be32(head, 8)), be32(head, 12));
    if at >= data_at || count > 64 {
        return bad("wrong description");
    }
    let mut raw = vec![0; (data_at - at).min(0x1000) as usize];
    file.seek(SeekFrom::Start(at))?;
    file.read_exact(&mut raw)?;
    let (mut kind, mut folder, mut rest) = (0, None, raw.as_slice());
    for _ in 0..count {
        if rest.len() < 8 {
            break;
        }
        let (id, size) = (be32(rest, 0), be32(rest, 4) as usize);
        let Some(value) = rest.get(8..8 + size.min(0x1000)) else { break };
        match id {
            2 if value.len() >= 4 => kind = be32(value, 0),
            0xA if value.len() > 8 => {
                let text = value[8..].split(|b| *b == 0).next().unwrap_or_default();
                folder = Some(String::from_utf8_lossy(text).into_owned());
            }
            _ => {}
        }
        rest = &rest[8 + value.len()..];
    }
    Ok((kind, folder))
}

/// A text from a PARAM.SFO file.
pub fn sfo_text(sfo: &[u8], key: &str) -> Option<String> {
    let le32 = |at: usize| Some(u32::from_le_bytes(sfo.get(at..at + 4)?.try_into().ok()?) as usize);
    if !sfo.starts_with(b"\0PSF") {
        return None;
    }
    let (keys, values, count) = (le32(8)?, le32(12)?, le32(16)?);
    for i in 0..count.min(256) {
        let row = 20 + i * 16;
        let name_at = keys + u16::from_le_bytes(sfo.get(row..row + 2)?.try_into().ok()?) as usize;
        let name = sfo.get(name_at..)?.split(|b| *b == 0).next()?;
        if name == key.as_bytes() {
            let (length, at) = (le32(row + 4)?, values + le32(row + 12)?);
            let text = sfo.get(at..at.checked_add(length)?)?.split(|b| *b == 0).next()?;
            return Some(String::from_utf8_lossy(text).into_owned()).filter(|t| !t.is_empty());
        }
    }
    None
}

// ---- telling the PS3 ---------------------------------------------------------------------------

fn sha1(parts: &[&[u8]]) -> [u8; 20] {
    let mut h = Sha1::new();
    parts.iter().for_each(|p| h.update(p));
    h.finalize().into()
}

/// A small package (debug kind, which custom firmware takes) with these files at its top.
pub fn write(content_id: &str, content_type: u32, files: &[(&str, &[u8])]) -> Vec<u8> {
    let pad = |v: &mut Vec<u8>| v.resize(v.len().next_multiple_of(16), 0);
    let mut table = vec![0; files.len() * 32];
    let mut bodies = Vec::new();
    for (i, (name, _)) in files.iter().enumerate() {
        let at = table.len() as u32;
        table[i * 32..i * 32 + 4].copy_from_slice(&at.to_be_bytes());
        table[i * 32 + 4..i * 32 + 8].copy_from_slice(&(name.len() as u32).to_be_bytes());
        table.extend_from_slice(name.as_bytes());
        pad(&mut table);
    }
    let names_end = table.len();
    for (i, (_, body)) in files.iter().enumerate() {
        let at = (names_end + bodies.len()) as u64;
        table[i * 32 + 8..i * 32 + 16].copy_from_slice(&at.to_be_bytes());
        table[i * 32 + 16..i * 32 + 24].copy_from_slice(&(body.len() as u64).to_be_bytes());
        table[i * 32 + 24..i * 32 + 28].copy_from_slice(&0x8000_0003u32.to_be_bytes());
        bodies.extend_from_slice(body);
        pad(&mut bodies);
    }
    let plain: Vec<u8> = files.iter().flat_map(|(_, b)| b.iter().copied()).collect();
    let mut data = table.clone();
    data.extend_from_slice(&bodies);

    let mut head = vec![0u8; 0x80];
    head[..4].copy_from_slice(MAGIC);
    let words = [(4, 1u32), (8, 0xC0), (12, 5), (16, 0x80), (20, files.len() as u32)];
    words.iter().for_each(|(at, v)| head[*at..at + 4].copy_from_slice(&v.to_be_bytes()));
    let sizes = [(24, data.len() as u64 + 0x1A0), (32, 0x140), (40, data.len() as u64)];
    sizes.iter().for_each(|(at, v)| head[*at..at + 8].copy_from_slice(&v.to_be_bytes()));
    let id = &content_id.as_bytes()[..content_id.len().min(0x30)];
    head[0x30..0x30 + id.len()].copy_from_slice(id);
    let empty = [0u8; 0x50];
    let digest = sha1(&[&plain, &head[..0x30], &empty, &table]);
    head[0x60..0x70].copy_from_slice(&digest[..16]);
    let seed: [u8; 16] = digest[..16].try_into().unwrap();
    head[0x70..0x80].copy_from_slice(&debug_block(&seed, u64::MAX));

    let mut meta = Vec::new();
    for v in [1, 4, 3, 2, 4, content_type.max(1), 3, 4, 0x0E, 4, 8, 0, data.len() as u32, 5, 4] {
        meta.extend_from_slice(&u32::to_be_bytes(v));
    }
    meta.extend_from_slice(&[0x10, 0x61, 0, 0]);
    let middle = |b: &[u8]| -> [u8; 16] { sha1(&[b])[3..19].try_into().unwrap() };
    let (head_sum, meta_sum) = (middle(&head), middle(&meta));
    let mut meta_mac = vec![0u8; 0x30];
    Cipher { debug: true, seed: meta_sum }.apply(0, &mut meta_mac);
    let mut head_mac = meta_mac.clone();
    Cipher { debug: true, seed: head_sum }.apply(0, &mut head_mac);
    Cipher { debug: true, seed }.apply(0, &mut data);
    [&head, &head_sum[..], &head_mac, &meta, &meta_sum, &meta_mac, &data, &[0; 0x60]].concat()
}

// ---- a complete game folder as a package --------------------------------------------------------

#[derive(Debug, Error)]
pub enum BuildError {
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error(transparent)]
    Game(#[from] disc::GameFolderError),
    #[error(transparent)]
    Package(#[from] PkgError),
    #[error("The output file is already there: {}", .0.display())]
    Exists(PathBuf),
    #[error("The game has a name a package cannot hold: {0}")]
    BadName(String),
    #[error("The game has too many files and folders for one package")]
    TooMany,
    #[error("USRDIR/EBOOT.BIN is not a PS3 executable (SCE or ELF)")]
    BadExecutable,
    #[error("This game's USRDIR/EBOOT.BIN is disc-formatted and would fail to start from a standalone package (PS3 error 80029530). Use a compatible replacement executable or copy it with the disc's firmware patch package.")]
    NeedsHomeExecutable,
    #[error("A game file changed while the package was being written: {0}")]
    Changed(String),
    #[error("Stopped")]
    Stopped,
}

/// Told how many more bytes are read; answers `false` to stop. Every file is read twice.
pub type Tick<'a> = &'a mut dyn FnMut(u64) -> bool;

fn tick(on: Tick, bytes: usize) -> Result<(), BuildError> {
    if on(bytes as u64) {
        Ok(())
    } else {
        Err(BuildError::Stopped)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BuiltPackage {
    pub path: PathBuf,
    pub bytes: u64,
    pub content_id: String,
    pub title: String,
    pub title_id: String,
    pub files: usize,
}

enum Body {
    Folder,
    File { path: PathBuf, size: u64 },
    Bytes(Vec<u8>),
}

struct Entry {
    name: String,
    flags: u32,
    name_at: u64,
    data_at: u64,
    size: u64,
    body: Body,
}

fn align16(n: u64) -> u64 {
    n.next_multiple_of(16)
}

fn put32(out: &mut [u8], at: usize, value: u32) {
    out[at..at + 4].copy_from_slice(&value.to_be_bytes());
}

fn put64(out: &mut [u8], at: usize, value: u64) {
    out[at..at + 8].copy_from_slice(&value.to_be_bytes());
}

fn hash_layer(file: &mut impl Write, whole: &mut Sha1, bytes: &[u8]) -> io::Result<()> {
    file.write_all(bytes)?;
    whole.update(bytes);
    Ok(())
}

fn valid_pkg_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME as usize
        && !name.contains('\\')
        && !name.chars().any(char::is_control)
        && name.split('/').all(|p| !p.is_empty() && p != "." && p != "..")
}

fn read_exact_changed(file: &mut StdFile, buf: &mut [u8], name: &str) -> Result<(), BuildError> {
    file.read_exact(buf).map_err(|e| match e.kind() {
        io::ErrorKind::UnexpectedEof => BuildError::Changed(name.into()),
        _ => BuildError::Io(e),
    })
}

fn hash_body(qa: &mut Sha1, entry: &Entry, on: Tick) -> Result<(), BuildError> {
    match &entry.body {
        Body::Folder => {}
        Body::Bytes(bytes) => {
            if bytes.len() as u64 != entry.size {
                return Err(BuildError::Changed(entry.name.clone()));
            }
            qa.update(bytes);
        }
        Body::File { path, size } => {
            let mut file = StdFile::open(path)?;
            if file.metadata()?.len() != *size {
                return Err(BuildError::Changed(entry.name.clone()));
            }
            let mut left = *size;
            let mut buf = vec![0u8; 64 << 10];
            while left > 0 {
                let n = left.min(buf.len() as u64) as usize;
                read_exact_changed(&mut file, &mut buf[..n], &entry.name)?;
                qa.update(&buf[..n]);
                tick(on, n)?;
                left -= n as u64;
            }
            let mut extra = [0u8];
            if file.read(&mut extra)? != 0 {
                return Err(BuildError::Changed(entry.name.clone()));
            }
        }
    }
    Ok(())
}

fn write_body(
    out: &mut impl Write,
    whole: &mut Sha1,
    cipher: &Cipher,
    entry: &Entry,
    on: Tick,
) -> Result<(), BuildError> {
    let mut at = 0u64;
    match &entry.body {
        Body::Folder => return Ok(()),
        Body::Bytes(bytes) => {
            if bytes.len() as u64 != entry.size {
                return Err(BuildError::Changed(entry.name.clone()));
            }
            let mut bytes = bytes.clone();
            cipher.apply(entry.data_at, &mut bytes);
            hash_layer(out, whole, &bytes)?;
            at = entry.size;
        }
        Body::File { path, size } => {
            let mut file = StdFile::open(path)?;
            if file.metadata()?.len() != *size {
                return Err(BuildError::Changed(entry.name.clone()));
            }
            let mut buf = vec![0u8; 64 << 10];
            while at < *size {
                let n = (*size - at).min(buf.len() as u64) as usize;
                read_exact_changed(&mut file, &mut buf[..n], &entry.name)?;
                cipher.apply(entry.data_at + at, &mut buf[..n]);
                hash_layer(out, whole, &buf[..n])?;
                tick(on, n)?;
                at += n as u64;
            }
            let mut extra = [0u8];
            if file.read(&mut extra)? != 0 {
                return Err(BuildError::Changed(entry.name.clone()));
            }
        }
    }
    let pad = align16(at) - at;
    if pad > 0 {
        let mut zeros = vec![0u8; pad as usize];
        cipher.apply(entry.data_at + at, &mut zeros);
        hash_layer(out, whole, &zeros)?;
    }
    Ok(())
}

/// What an interrupted run left beside `out`: hidden, and as large as the game.
pub(crate) fn forget_old_parts(out: &Path) {
    let (Some(name), Some(parent)) = (out.file_name().and_then(|n| n.to_str()), out.parent())
    else {
        return;
    };
    let start = format!(".{name}.");
    for entry in fs::read_dir(parent).into_iter().flatten().flatten() {
        let ours = entry.file_name().to_str().is_some_and(|n| {
            n.strip_prefix(&start).and_then(|n| n.strip_suffix(".part")).is_some_and(|n| {
                !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            })
        });
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|t| t.elapsed().is_ok_and(|age| age.as_secs() > 3600));
        if ours && old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

pub(crate) fn temp_path(out: &Path) -> PathBuf {
    let name = out.file_name().and_then(|n| n.to_str()).unwrap_or("game.pkg");
    let parent = out.parent().unwrap_or_else(|| Path::new("."));
    for n in 0u32..1000 {
        let path = parent.join(format!(".{name}.{}.{n}.part", std::process::id()));
        if !path.exists() {
            return path;
        }
    }
    parent.join(format!(".{name}.part"))
}

/// Pack a disc-layout game folder as an installable GameExec package. It streams the game from
/// and to disk, patches only the PARAM.SFO inside the package so the PS3 accepts it as a home game,
/// and leaves every source file alone.
pub fn build_folder(game: &GameFolder, out: &Path, on: Tick) -> Result<BuiltPackage, BuildError> {
    if out.exists() {
        return Err(BuildError::Exists(out.to_path_buf()));
    }
    if out.parent().is_none_or(|p| !p.is_dir()) {
        return Err(
            io::Error::new(io::ErrorKind::NotFound, "the output folder does not exist").into()
        );
    }
    let payload = disc::payload(&game.game_dir)?;
    let sfo_path = game.game_dir.join("PARAM.SFO");
    let sfo = fs::read(&sfo_path)?;
    let category = sfo_text(&sfo, "CATEGORY").unwrap_or_default();
    let mut prefix = Vec::with_capacity(1024);
    StdFile::open(game.game_dir.join("USRDIR/EBOOT.BIN"))?.take(1024).read_to_end(&mut prefix)?;
    if !executable_is_home_ready(&category, &prefix) {
        return Err(BuildError::NeedsHomeExecutable);
    }
    let patched_sfo = disc::home_ready_sfo(&sfo)?;
    let mut entries = Vec::with_capacity(payload.dirs.len() + payload.files.len());
    for dir in payload.dirs {
        if !valid_pkg_name(&dir) {
            return Err(BuildError::BadName(dir));
        }
        entries.push(Entry {
            name: dir,
            flags: 0x8000_0004,
            name_at: 0,
            data_at: 0,
            size: 0,
            body: Body::Folder,
        });
    }
    let mut saw_eboot = false;
    let mut saw_sfo = false;
    for file in payload.files {
        if !valid_pkg_name(&file.rel) {
            return Err(BuildError::BadName(file.rel));
        }
        if file.rel == "PARAM.SFO" {
            saw_sfo = true;
            entries.push(Entry {
                name: file.rel,
                flags: 0x8000_0003,
                name_at: 0,
                data_at: 0,
                size: patched_sfo.len() as u64,
                body: Body::Bytes(patched_sfo.clone()),
            });
            continue;
        }
        if file.rel == "USRDIR/EBOOT.BIN" {
            let mut magic = [0u8; 4];
            StdFile::open(&file.path)?.read_exact(&mut magic)?;
            if &magic != b"SCE\0" && &magic != b"\x7fELF" {
                return Err(BuildError::BadExecutable);
            }
            saw_eboot = true;
        }
        let size = file.size;
        entries.push(Entry {
            name: file.rel,
            flags: 0x8000_0003,
            name_at: 0,
            data_at: 0,
            size,
            body: Body::File { path: file.path, size },
        });
    }
    if !saw_sfo || !saw_eboot {
        return Err(if !saw_sfo {
            disc::GameFolderError::BadSfo("PARAM.SFO is missing".into()).into()
        } else {
            BuildError::BadExecutable
        });
    }
    if entries.len() > MAX_FILES as usize {
        return Err(BuildError::TooMany);
    }

    let mut cursor = entries.len() as u64 * 32;
    for entry in &mut entries {
        entry.name_at = cursor;
        cursor = cursor.checked_add(align16(entry.name.len() as u64)).ok_or(BuildError::TooMany)?;
        if cursor > u64::from(u32::MAX) {
            return Err(BuildError::TooMany);
        }
    }
    let names_end = cursor;
    for entry in &mut entries {
        entry.data_at = cursor;
        if !matches!(entry.body, Body::Folder) {
            cursor = cursor.checked_add(align16(entry.size)).ok_or(BuildError::TooMany)?;
        }
    }
    let data_size = cursor;
    let table_bytes = usize::try_from(names_end).map_err(|_| BuildError::TooMany)?;
    let mut table = vec![0u8; table_bytes];
    for (i, entry) in entries.iter().enumerate() {
        let row = i * 32;
        put32(&mut table, row, u32::try_from(entry.name_at).map_err(|_| BuildError::TooMany)?);
        put32(&mut table, row + 4, entry.name.len() as u32);
        put64(&mut table, row + 8, entry.data_at);
        put64(&mut table, row + 16, entry.size);
        put32(&mut table, row + 24, entry.flags);
        let at = entry.name_at as usize;
        table[at..at + entry.name.len()].copy_from_slice(entry.name.as_bytes());
    }

    let mut qa = Sha1::new();
    for entry in &entries {
        hash_body(&mut qa, entry, on)?;
    }
    let mut head = [0u8; 0x80];
    let words = [u32::from_be_bytes(*MAGIC), 1, 0xC0, 5, 0x80, entries.len() as u32];
    for (i, v) in words.iter().enumerate() {
        head[i * 4..i * 4 + 4].copy_from_slice(&v.to_be_bytes());
    }
    let sizes = [data_size.checked_add(0x1A0).ok_or(BuildError::TooMany)?, 0x140, data_size];
    for (i, v) in sizes.iter().enumerate() {
        head[24 + i * 8..32 + i * 8].copy_from_slice(&v.to_be_bytes());
    }
    let id = game.content_id.as_bytes();
    if id.is_empty() || id.len() > 0x30 || !is_plain(&game.content_id, 0x30) {
        return Err(BuildError::BadName(game.content_id.clone()));
    }
    head[0x30..0x30 + id.len()].copy_from_slice(id);
    qa.update(&head[..0x30]);
    qa.update([0u8; 0x50]);
    qa.update(&table);
    let digest: [u8; 20] = qa.finalize().into();
    head[0x60..0x70].copy_from_slice(&digest[..16]);
    let seed: [u8; 16] = digest[..16].try_into().unwrap();
    let licensee = debug_block(&seed, u64::MAX);
    head[0x70..0x80].copy_from_slice(&licensee);

    let mut meta = vec![0u8; 0x40];
    let fields = [1u32, 4, 3, 2, 4, 5, 3, 4, 0x0E, 4, 8];
    for (i, v) in fields.iter().enumerate() {
        put32(&mut meta, i * 4, *v);
    }
    put64(&mut meta, 44, data_size);
    put32(&mut meta, 52, 5);
    put32(&mut meta, 56, 4);
    meta[60] = 0x10;
    meta[61] = 0x61;
    let head_sha: [u8; 16] = sha1(&[&head])[3..19].try_into().unwrap();
    let meta_sha: [u8; 16] = sha1(&[&meta])[3..19].try_into().unwrap();
    let mut meta_mac = vec![0u8; 0x30];
    Cipher { debug: true, seed: meta_sha }.apply(0, &mut meta_mac);
    let mut head_mac = meta_mac.clone();
    Cipher { debug: true, seed: head_sha }.apply(0, &mut head_mac);

    forget_old_parts(out);
    let temp = temp_path(out);
    let file = OpenOptions::new().write(true).create_new(true).open(&temp)?;
    let result = (|| -> Result<(), BuildError> {
        let mut writer = BufWriter::new(file);
        let mut whole = Sha1::new();
        let mut final_head = head;
        final_head[4..6].copy_from_slice(&0x8000u16.to_be_bytes());
        // The PS3 SDK finalizes after the header hash was made, so that hash is of the debug header.
        hash_layer(&mut writer, &mut whole, &final_head)?;
        hash_layer(&mut writer, &mut whole, &head_sha)?;
        hash_layer(&mut writer, &mut whole, &head_mac)?;
        hash_layer(&mut writer, &mut whole, &meta)?;
        hash_layer(&mut writer, &mut whole, &meta_sha)?;
        hash_layer(&mut writer, &mut whole, &meta_mac)?;
        let data_cipher = Cipher { debug: false, seed: licensee };
        let mut encrypted_table = table;
        data_cipher.apply(0, &mut encrypted_table);
        hash_layer(&mut writer, &mut whole, &encrypted_table)?;
        let mut at = encrypted_table.len() as u64;
        for entry in &entries {
            if matches!(entry.body, Body::Folder) {
                continue;
            }
            if at != entry.data_at {
                return Err(BuildError::Changed(entry.name.clone()));
            }
            write_body(&mut writer, &mut whole, &data_cipher, entry, on)?;
            at = entry.data_at + align16(entry.size);
        }
        if at != data_size {
            return Err(BuildError::Changed("package layout".into()));
        }
        hash_layer(&mut writer, &mut whole, &[0u8; 0x40])?;
        let tail: [u8; 20] = whole.finalize().into();
        writer.write_all(&tail)?;
        // A PS3 package reserves 0x20 bytes for the trailing SHA-1, though SHA-1 itself is 20.
        writer.write_all(&[0u8; 12])?;
        writer.flush()?;
        Ok(())
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&temp);
        return Err(e);
    }
    if out.exists() {
        let _ = fs::remove_file(&temp);
        return Err(BuildError::Exists(out.to_path_buf()));
    }
    fs::rename(&temp, out).map_err(|e| {
        let _ = fs::remove_file(&temp);
        BuildError::Io(e)
    })?;
    let bytes = fs::metadata(out)?.len();
    let mut header = [0u8; 0x80];
    if let Err(e) = StdFile::open(out).and_then(|mut f| f.read_exact(&mut header)) {
        let _ = fs::remove_file(out);
        return Err(e.into());
    }
    let declared_data = u64::from_be_bytes(header[0x28..0x30].try_into().unwrap());
    if bytes != 0x140 + declared_data + 0x60 {
        let _ = fs::remove_file(out);
        return Err(BuildError::Changed("package size".into()));
    }
    let mut check = match StdFile::open(out)
        .map_err(BuildError::Io)
        .and_then(|mut f| Package::read(&mut f).map_err(BuildError::Package))
    {
        Ok(package) => package,
        Err(e) => {
            let _ = fs::remove_file(out);
            return Err(e);
        }
    };
    // Validate what the rest of PS3Upload will need, and remove a package that fails it.
    let valid = check.folder == game.title_id
        && check.content_type == 5
        && check.only_by_ps3.is_none()
        && check.sfo.as_deref().and_then(|s| sfo_text(s, "CATEGORY")).as_deref() == Some("HG")
        && check
            .sfo
            .as_deref()
            .and_then(|s| sfo_text(s, "TITLE_ID"))
            .is_some_and(|id| id.trim().eq_ignore_ascii_case(&game.title_id));
    if !valid {
        let _ = fs::remove_file(out);
        return Err(BuildError::Changed("package check".into()));
    }
    check.items.clear();
    let file_count = entries.iter().filter(|e| !matches!(e.body, Body::Folder)).count();
    Ok(BuiltPackage {
        path: out.to_path_buf(),
        bytes,
        content_id: game.content_id.clone(),
        title: game.title.clone(),
        title_id: game.title_id.clone(),
        files: file_count,
    })
}

/// Where the PS3 keeps packages that wait to be installed.
pub const TASKS: &str = "/dev_hdd0/vsh/game_pkg";
/// Our tasks' numbers start here, away from the PS3's own.
pub const FIRST_TASK: u32 = 80_000_002;

fn field(out: &mut Vec<u8>, id: u32, value: &[u8]) {
    let length = (value.len() as u32).to_be_bytes();
    [&id.to_be_bytes(), &length, &length].iter().for_each(|b| out.extend_from_slice(*b));
    out.extend_from_slice(value);
}

/// The files of an install task beside the package: name and content. `folder` is the task's own.
pub fn task_files(
    folder: &str,
    title: &str,
    package: &str,
    size: u64,
) -> [(&'static str, Vec<u8>); 3] {
    let describe = |second: bool| {
        let mut out = vec![0, 0, 0, 0];
        for (id, value) in [
            (0x64u32, &[0, 0, 0, 0][..]),
            (0x65, &[0, 0, 0, 0]),
            (0x66, &[0]),
            (0x6B, &[0, 0, 0, 3]),
            (0x68, &[0, 0, 0, 0]),
            (0x6C, &[0, 0, 0, 0]),
            (0xDA, &[1]),
            (0xCD, &[1]),
        ] {
            field(&mut out, id, value);
        }
        field(&mut out, 0xD0, &size.to_be_bytes());
        field(&mut out, 0xCE, &size.to_be_bytes());
        field(&mut out, 0x69, format!("\u{2605} Install \"{title}\"\0").as_bytes());
        field(&mut out, 0xCB, format!("{package}\0").as_bytes());
        let icon = format!("{folder}/ICON_FILE\0");
        if second {
            field(&mut out, 0x00, icon.as_bytes());
        }
        field(&mut out, 0x6A, icon.as_bytes());
        for (id, value) in [
            (0xF0u32, &[0, 0, 0, 5][..]),
            (0xF1, &[1]),
            (0xF2, &[0]),
            (0xF4, &[0, 0, 0x19, 0x62]),
            (0xDA, &[1]),
            (0xCD, &[0]),
            (0xEC, &[1]),
            (0xFC, &[0]),
        ] {
            field(&mut out, id, value);
        }
        out
    };
    [("d0.pdb", describe(false)), ("d1.pdb", describe(true)), ("f0.pdb", Vec::new())]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn sfo(title: &str) -> Vec<u8> {
        let value = [title.as_bytes(), b"\0"].concat();
        let mut b = b"\0PSF\x01\x01\0\0".to_vec();
        for v in [36u32, 44, 1] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b.extend_from_slice(&[0, 0, 4, 2]);
        for v in [value.len() as u32, 128, 0] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b.extend_from_slice(b"TITLE\0\0\0");
        b.extend_from_slice(&value);
        b
    }

    fn game_sfo(category: &str) -> Vec<u8> {
        let texts = [
            ("CATEGORY", category),
            ("TITLE", "Test Game"),
            ("TITLE_ID", "TEST00001"),
            ("VERSION", "01.02"),
        ];
        let (mut rows, mut keys, mut values) = (vec![], vec![], vec![]);
        for (key, value) in texts {
            rows.extend_from_slice(&(keys.len() as u16).to_le_bytes());
            rows.extend_from_slice(&[4, 2]);
            let size = value.len() as u32 + 1;
            rows.extend_from_slice(&size.to_le_bytes());
            rows.extend_from_slice(&size.to_le_bytes());
            rows.extend_from_slice(&(values.len() as u32).to_le_bytes());
            keys.extend_from_slice(key.as_bytes());
            keys.push(0);
            values.extend_from_slice(value.as_bytes());
            values.push(0);
        }
        let keys_at = 20 + rows.len() as u32;
        let values_at = keys_at + keys.len() as u32;
        let mut out = b"\0PSF\x01\x01\0\0".to_vec();
        for v in [keys_at, values_at, texts.len() as u32] {
            out.extend_from_slice(&v.to_le_bytes());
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

    fn unpack(p: &Package, raw: &[u8], name: &str) -> Vec<u8> {
        let i = p.items.iter().find(|i| i.name == name).unwrap();
        let at = (p.data_at + i.at) as usize;
        let mut b = raw[at..at + i.size as usize].to_vec();
        p.cipher.apply(i.at, &mut b);
        b
    }

    #[test]
    fn writes_what_it_reads() {
        let (s, icon) = (sfo("My \"Game\""), vec![7u8; 1001]);
        let raw = write(
            "UP0001-TEST00001_00-0000000000000000",
            5,
            &[("ICON0.PNG", &icon), ("PARAM.SFO", &s)],
        );
        let p = Package::read(&mut Cursor::new(&raw)).unwrap();
        assert_eq!((p.folder.as_str(), p.content_type, p.only_by_ps3), ("TEST00001", 5, None));
        assert_eq!(p.title, "My  Game ");
        assert_eq!(unpack(&p, &raw, "ICON0.PNG"), icon);
        assert_eq!(p.sfo.unwrap(), s);
        for cut in [0, 3, 100, 0x140, raw.len() - 0x70] {
            assert!(Package::read(&mut Cursor::new(&raw[..cut])).is_err(), "{cut}");
        }
    }

    #[test]
    fn any_piece_alone() {
        for debug in [true, false] {
            let c = Cipher { debug, seed: *b"0123456789abcde\xff" };
            let mut whole = vec![0u8; 1000];
            c.apply(0, &mut whole);
            for (at, n) in [(0, 1), (5, 40), (16, 16), (31, 500), (999, 1)] {
                let mut part = vec![0u8; n];
                c.apply(at as u64, &mut part);
                assert_eq!(part, whole[at..at + n]);
            }
        }
    }

    #[test]
    fn names_stay_inside() {
        assert!(is_safe_name("USRDIR/EBOOT.BIN"));
        for bad in ["../x", "a/../b", "/a", "a//b", "a\\b", "", "a\nb"] {
            assert!(!is_safe_name(bad), "{bad}");
        }
    }

    #[test]
    fn builds_a_disc_folder_as_a_game_package() {
        let dir = tempfile::tempdir().unwrap();
        let game = dir.path().join("PS3_GAME");
        std::fs::create_dir_all(game.join("USRDIR/data")).unwrap();
        let mut eboot = sce(8, 0x8000);
        eboot.extend_from_slice(b"this stands in for a signed executable");
        eboot.extend_from_slice(&[0x5a; 2000]);
        let asset = vec![0x5au8; 70_001];
        std::fs::write(game.join("PARAM.SFO"), game_sfo("DG")).unwrap();
        std::fs::write(game.join("USRDIR/EBOOT.BIN"), &eboot).unwrap();
        std::fs::write(game.join("USRDIR/data/asset.bin"), &asset).unwrap();
        std::fs::write(game.join("USRDIR/.DS_Store"), b"junk").unwrap();
        std::fs::create_dir_all(dir.path().join("PS3_UPDATE/PS3")).unwrap();
        std::fs::write(dir.path().join("PS3_UPDATE/PS3/PS3UPDAT.PUP"), b"firmware").unwrap();
        let found = disc::inspect(dir.path()).unwrap();
        let out = dir.path().join("TEST00001.pkg");
        // Stopped on the way, in the first and in the second reading: nothing stays behind.
        for most in [1u64, found.bytes + 1] {
            let mut read = 0;
            let mut on = |n| {
                read += n;
                read < most
            };
            assert!(matches!(build_folder(&found, &out, &mut on), Err(BuildError::Stopped)));
            let parts = std::fs::read_dir(dir.path()).unwrap().flatten();
            assert!(parts.into_iter().all(|e| !e.file_name().to_string_lossy().ends_with(".part")));
            assert!(!out.exists());
        }
        let mut read = 0;
        let mut on = |n| {
            read += n;
            true
        };
        let built = build_folder(&found, &out, &mut on).unwrap();
        // All but the PARAM.SFO, which is made and not read.
        assert_eq!(read, 2 * (found.bytes - game_sfo("DG").len() as u64));
        assert_eq!((built.title_id.as_str(), built.files), ("TEST00001", 3));
        let raw = std::fs::read(&out).unwrap();
        assert_eq!(built.bytes, raw.len() as u64);
        assert_eq!(&raw[4..8], &[0x80, 0, 0, 1]);
        let data_size = u64::from_be_bytes(raw[0x28..0x30].try_into().unwrap());
        assert_eq!(raw.len() as u64, 0x1a0 + data_size);
        assert_eq!(&raw[raw.len() - 32..raw.len() - 12], &sha1(&[&raw[..raw.len() - 32]])[..]);
        assert_eq!(&raw[raw.len() - 12..], &[0u8; 12]);
        let p = Package::read(&mut Cursor::new(&raw)).unwrap();
        assert_eq!((p.folder.as_str(), p.content_type, p.only_by_ps3), ("TEST00001", 5, None));
        assert_eq!(p.eboot.and_then(|e| e.app_type), Some(8));
        let sfo = p.sfo.as_ref().unwrap();
        assert_eq!(sfo_text(sfo, "CATEGORY").as_deref(), Some("HG"));
        assert_eq!(sfo_text(sfo, "TITLE").as_deref(), Some("Test Game"));
        assert_eq!(unpack(&p, &raw, "PARAM.SFO"), sfo.clone());
        assert_eq!(unpack(&p, &raw, "USRDIR/EBOOT.BIN"), eboot);
        assert_eq!(unpack(&p, &raw, "USRDIR/data/asset.bin"), asset);
        assert!(!p.items.iter().any(|i| i.name.starts_with("PS3_UPDATE")));
        assert!(!p.items.iter().any(|i| i.name.contains(".DS_Store")));
        assert_eq!(
            sfo_text(&std::fs::read(game.join("PARAM.SFO")).unwrap(), "CATEGORY").as_deref(),
            Some("DG")
        );
        assert!(matches!(build_folder(&found, &out, &mut |_| true), Err(BuildError::Exists(_))));
    }

    #[test]
    fn refuses_to_make_a_package_from_a_disc_only_executable() {
        let dir = tempfile::tempdir().unwrap();
        let game = dir.path().join("PS3_GAME");
        std::fs::create_dir_all(game.join("USRDIR")).unwrap();
        std::fs::write(game.join("PARAM.SFO"), game_sfo("DG")).unwrap();
        std::fs::write(game.join("USRDIR/EBOOT.BIN"), sce(4, 0x1c)).unwrap();
        let found = disc::inspect(dir.path()).unwrap();
        let out = dir.path().join("TEST00001.pkg");
        assert!(matches!(
            build_folder(&found, &out, &mut |_| true),
            Err(BuildError::NeedsHomeExecutable)
        ));
        assert!(!out.exists());
    }

    /// The fixed start and end of a task file, as PKGi and PKG Manager write them.
    #[test]
    fn a_task_as_others_write_it() {
        let [(_, d0), (_, d1), (_, f0)] =
            task_files("/dev_hdd0/vsh/game_pkg/80000002", "T", "x.pkg", 0x1234);
        let start = "00000000000000640000000400000004000000000000006500000004000000040000000000000066000000010000000100\
                     0000006b0000000400000004000000030000006800000004000000040000000000000006c";
        let hex: String = d0.iter().map(|b| format!("{b:02x}")).collect();
        assert!(hex.starts_with(&start[..150]), "{hex}");
        let end = "000000f0000000040000000400000005000000f1000000010000000101000000f2000000010000000100000000f400000004\
                   0000000400001962000000da000000010000000101000000cd000000010000000100000000ec000000010000000101000000\
                   fc000000010000000100";
        assert!(hex.ends_with(end), "{hex}");
        assert_eq!(d1.len() - d0.len(), 12 + "/dev_hdd0/vsh/game_pkg/80000002/ICON_FILE\0".len());
        assert!(f0.is_empty());
    }
}
