//! PS3 packages (`.pkg`): what is in one, and its files in the clear, read piece by piece so that a
//! large package never has to be unpacked on this computer.
//!
//! Also writes the two things that make the PS3 list a game whose files were put there by us: a tiny
//! package with only its description, and the install task that offers it in Package Manager. How that
//! works was learned from PKG Manager for PS3 (https://github.com/HunterBowTen/ps3-pkg-manager, GPL-3.0),
//! and the task's fixed bytes are the ones it and PKGi use.

use std::io::{self, Read, Seek, SeekFrom};

use aes::cipher::{Block, BlockCipherEncrypt, KeyInit};
use aes::Aes128;
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use thiserror::Error;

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
