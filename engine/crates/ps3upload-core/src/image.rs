//! Makes a disc image (`.iso`) of a disc game's folder, as the PS3 takes it from Cobra: nothing in it is encrypted.
//! ISO 9660 with two lists of the same files: names in capitals, and as they are (Joliet).

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use crate::disc::{self, GameFolder, PayloadFile};
use crate::pkg::{BuildError, BuiltPackage, Tick};

const SECTOR: u64 = 2048;
/// A file's size has 32 bits here. A larger one has several records, each but the last of whole sectors.
const MOST: u64 = 0xFFFF_F800;
/// The two descriptions of the volume, and the end of them, are in sectors 16 to 18.
const TABLES_AT: u64 = 19;

#[derive(Debug, Default)]
struct Folder {
    name: String,
    above: usize,
    folders: Vec<usize>,
    files: Vec<usize>,
}

struct Tree {
    /// The top one first, then level by level.
    folders: Vec<Folder>,
    files: Vec<PayloadFile>,
}

/// What of the disc goes into the image: all of it but the PS3's own update, which nobody should install from there.
fn parts(game: &GameFolder) -> Result<(Vec<String>, Vec<PayloadFile>), BuildError> {
    let mut wanted = vec![("PS3_GAME".to_string(), game.game_dir.clone())];
    let (mut dirs, mut files) = (Vec::new(), Vec::new());
    // Chosen was a game's folder by itself: what lies around it is not from its disc.
    if game.root.join("PS3_GAME") == game.game_dir {
        for one in fs::read_dir(&game.root)? {
            let one = one?;
            let name = one.file_name().to_string_lossy().into_owned();
            if name.starts_with("PS3_") && name != "PS3_GAME" && name != "PS3_UPDATE" {
                wanted.push((name, one.path()));
            }
        }
    }
    for (name, path) in wanted {
        let meta = fs::symlink_metadata(&path)?;
        if meta.is_file() {
            files.push(PayloadFile { rel: name, path, size: meta.len() });
        } else if meta.is_dir() {
            let inside = disc::payload(&path)?;
            dirs.extend(inside.dirs.iter().map(|d| format!("{name}/{d}")));
            files.extend(
                inside
                    .files
                    .into_iter()
                    .map(|f| PayloadFile { rel: format!("{name}/{}", f.rel), ..f }),
            );
            dirs.push(name);
        }
    }
    Ok((dirs, files))
}

/// How many bytes are read for the image. It is a little larger than that.
pub fn bytes(game: &GameFolder) -> Result<u64, BuildError> {
    Ok(parts(game)?.1.iter().map(|f| f.size).sum())
}

fn tree(game: &GameFolder) -> Result<Tree, BuildError> {
    let (dirs, mut files) = parts(game)?;
    let mut by_level: Vec<&String> = dirs.iter().collect();
    // By level, then by the folder above, then by name: "A" and what is in it before "A-B".
    by_level.sort_by_key(|d| {
        let parts: Vec<String> = d.split('/').map(str::to_ascii_uppercase).collect();
        (parts.len(), parts)
    });
    let mut folders = vec![Folder::default()];
    let mut place = BTreeMap::from([(String::new(), 0)]);
    for dir in by_level {
        let (above, name) = dir.rsplit_once('/').unwrap_or(("", dir));
        let above = *place.get(above).ok_or_else(|| BuildError::Changed(dir.clone()))?;
        place.insert(dir.clone(), folders.len());
        let now = folders.len();
        folders[above].folders.push(now);
        folders.push(Folder { name: name.to_string(), above, ..Folder::default() });
    }
    files.sort_by_key(|f| f.rel.to_ascii_uppercase());
    for (i, file) in files.iter().enumerate() {
        let (above, _) = file.rel.rsplit_once('/').unwrap_or(("", &file.rel));
        let above = *place.get(above).ok_or_else(|| BuildError::Changed(file.rel.clone()))?;
        folders[above].files.push(i);
    }
    // Two names that differ only in "a" and "A" would be one on the PS3, and longer ones do not fit into a record.
    for folder in &folders {
        let names = folder.folders.iter().map(|n| &folders[*n].name);
        let names = names.chain(folder.files.iter().map(|n| &files[*n].rel));
        let mut seen = std::collections::HashSet::new();
        for name in names {
            let last = name.rsplit('/').next().unwrap_or(name);
            if last.encode_utf16().count() > 100
                || !last.is_ascii()
                || !seen.insert(last.to_ascii_uppercase())
            {
                return Err(BuildError::BadName(name.clone()));
            }
        }
    }
    if folders.len() > usize::from(u16::MAX) {
        return Err(BuildError::TooMany);
    }
    Ok(Tree { folders, files })
}

/// Once in each order of its bytes. The PS3 reads the second one.
fn both(value: u32) -> [u8; 8] {
    let mut out = [0; 8];
    out[..4].copy_from_slice(&value.to_le_bytes());
    out[4..].copy_from_slice(&value.to_be_bytes());
    out
}

fn wide(name: &str) -> Vec<u8> {
    name.encode_utf16().flat_map(u16::to_be_bytes).collect()
}

#[derive(Clone, Copy, PartialEq)]
enum Names {
    Capitals,
    AsTheyAre,
}

impl Names {
    fn of(self, name: &str, folder: bool) -> Vec<u8> {
        let name = if folder { name.to_string() } else { format!("{name};1") };
        match self {
            Self::Capitals => name.to_ascii_uppercase().into_bytes(),
            Self::AsTheyAre => wide(&name),
        }
    }

    /// Text of a fixed length, filled up with spaces.
    fn text(self, text: &str, length: usize) -> Vec<u8> {
        let mut out = match self {
            Self::Capitals => text.as_bytes().to_vec(),
            Self::AsTheyAre => wide(text),
        };
        while out.len() < length {
            out.extend(if self == Self::Capitals { &b" "[..] } else { &b"\0 "[..] });
        }
        out.truncate(length);
        out
    }
}

/// `flags`: 2 is a folder, 0x80 says that the file goes on in the next record.
fn record(name: &[u8], sector: u64, size: u64, flags: u8) -> Vec<u8> {
    let mut r = vec![0u8; 33];
    r[2..10].copy_from_slice(&both(sector as u32));
    r[10..18].copy_from_slice(&both(size as u32));
    r[18..21].copy_from_slice(&[110, 1, 1]);
    r[25] = flags;
    r[28..32].copy_from_slice(&[1, 0, 0, 1]);
    r[32] = name.len() as u8;
    r.extend_from_slice(name);
    r.resize(r.len().next_multiple_of(2), 0);
    r[0] = r.len() as u8;
    r
}

struct Layout {
    names: Names,
    /// Where each folder's list is, and how many bytes of whole sectors it has.
    folders: Vec<(u64, u64)>,
    /// Where the table of all folders is, once in each order of bytes.
    tables: [u64; 2],
    table_size: u64,
}

impl Tree {
    fn list(&self, at: usize, names: Names, folders: &[(u64, u64)], files: &[u64]) -> Vec<u8> {
        let folder = &self.folders[at];
        let place = |n: usize| folders.get(n).copied().unwrap_or_default();
        let mut inside = Vec::new();
        for n in &folder.folders {
            let name = names.of(&self.folders[*n].name, true);
            inside.push((name.clone(), vec![record(&name, place(*n).0, place(*n).1, 2)]));
        }
        for n in &folder.files {
            let file = &self.files[*n];
            let name = names.of(file.rel.rsplit('/').next().unwrap_or(&file.rel), false);
            let (mut sector, mut left) = (files.get(*n).copied().unwrap_or_default(), file.size);
            let mut records = Vec::new();
            while left > MOST {
                records.push(record(&name, sector, MOST, 0x80));
                (sector, left) = (sector + MOST / SECTOR, left - MOST);
            }
            records.push(record(&name, sector, left, 0));
            inside.push((name, records));
        }
        inside.sort_by(|a, b| a.0.cmp(&b.0));
        let (here, above) = (place(at), place(folder.above));
        let dots = [record(b"\0", here.0, here.1, 2), record(b"\x01", above.0, above.1, 2)];
        let mut out: Vec<u8> = Vec::new();
        for one in dots.iter().chain(inside.iter().flat_map(|(_, records)| records)) {
            // A record never crosses into the next sector.
            if out.len() % SECTOR as usize + one.len() > SECTOR as usize {
                out.resize(out.len().next_multiple_of(SECTOR as usize), 0);
            }
            out.extend_from_slice(one);
        }
        out.resize(out.len().next_multiple_of(SECTOR as usize), 0);
        out
    }

    fn table(&self, names: Names, folders: &[(u64, u64)], big: bool) -> Vec<u8> {
        let mut out = Vec::new();
        for (i, folder) in self.folders.iter().enumerate() {
            let name = if i == 0 { vec![0] } else { names.of(&folder.name, true) };
            let sector = folders.get(i).map_or(0, |f| f.0) as u32;
            let above = folder.above as u16 + 1;
            out.extend([name.len() as u8, 0]);
            out.extend(if big { sector.to_be_bytes() } else { sector.to_le_bytes() });
            out.extend(if big { above.to_be_bytes() } else { above.to_le_bytes() });
            out.extend_from_slice(&name);
            out.resize(out.len().next_multiple_of(2), 0);
        }
        out
    }
}

fn volume(layout: &Layout, sectors: u32) -> Vec<u8> {
    let names = layout.names;
    let mut v = vec![0u8; SECTOR as usize];
    let mut put = |at: usize, bytes: &[u8]| v[at..at + bytes.len()].copy_from_slice(bytes);
    put(0, if names == Names::Capitals { b"\x01CD001\x01" } else { b"\x02CD001\x01" });
    put(8, &names.text("", 32));
    put(40, &names.text("PS3VOLUME", 32));
    put(80, &both(sectors));
    if names == Names::AsTheyAre {
        put(88, b"%/E"); // the names are UCS-2, level 3
    }
    put(120, &[1, 0, 0, 1, 1, 0, 0, 1]);
    put(128, &[0, 8, 8, 0]);
    put(132, &both(layout.table_size as u32));
    put(140, &(layout.tables[0] as u32).to_le_bytes());
    put(148, &(layout.tables[1] as u32).to_be_bytes());
    put(156, &record(b"\0", layout.folders[0].0, layout.folders[0].1, 2));
    put(190, &names.text("", 128 * 4 + 37 * 3));
    for at in [813, 830, 847, 864] {
        put(at, b"0000000000000000\0");
    }
    put(881, &[1]);
    v
}

/// The sectors before the files, and where each file starts.
fn plan(tree: &Tree, title_id: &str) -> Result<(Vec<u8>, Vec<u64>, u64), BuildError> {
    let mut at = TABLES_AT;
    let mut layouts = Vec::new();
    for names in [Names::Capitals, Names::AsTheyAre] {
        let table_size = tree.table(names, &[], false).len() as u64;
        let tables = [at, at + table_size.div_ceil(SECTOR)];
        at = tables[1] + table_size.div_ceil(SECTOR);
        layouts.push(Layout { names, folders: Vec::new(), tables, table_size });
    }
    for layout in &mut layouts {
        for i in 0..tree.folders.len() {
            let size = tree.list(i, layout.names, &[], &[]).len() as u64;
            layout.folders.push((at, size));
            at += size / SECTOR;
        }
    }
    let mut files = Vec::with_capacity(tree.files.len());
    for file in &tree.files {
        files.push(at);
        at += file.size.div_ceil(SECTOR);
    }
    let sectors = u32::try_from(at).map_err(|_| BuildError::TooMany)?;
    let first = files.first().copied().unwrap_or(at);
    let mut head = vec![0u8; (first * SECTOR) as usize];
    let mut put = |sector: u64, bytes: &[u8]| {
        let at = (sector * SECTOR) as usize;
        head[at..at + bytes.len()].copy_from_slice(bytes);
    };
    // How many parts are not encrypted (one), and that it is everything. Then whose disc it is.
    let plain: Vec<u8> =
        [1, 0, 0, sectors - 1].iter().flat_map(|n: &u32| n.to_be_bytes()).collect();
    put(0, &plain);
    let id = format!("{:<32}", format!("{}-{}", &title_id[..4], &title_id[4..]));
    put(1, &[b"PlayStation3\0\0\0\0", id.as_bytes()].concat());
    put(18, b"\xffCD001\x01");
    for (i, layout) in layouts.iter().enumerate() {
        put(16 + i as u64, &volume(layout, sectors));
        put(layout.tables[0], &tree.table(layout.names, &layout.folders, false));
        put(layout.tables[1], &tree.table(layout.names, &layout.folders, true));
        for (n, place) in layout.folders.iter().enumerate() {
            put(place.0, &tree.list(n, layout.names, &layout.folders, &files));
        }
    }
    Ok((head, files, u64::from(sectors) * SECTOR))
}

fn copy(
    from: &PayloadFile,
    to: &mut impl Write,
    buffer: &mut [u8],
    on: Tick,
) -> Result<(), BuildError> {
    let mut file = File::open(&from.path)?;
    let mut left = from.size;
    while left > 0 {
        let most = buffer.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        let n = file.read(&mut buffer[..most])?;
        if n == 0 {
            return Err(BuildError::Changed(from.rel.clone()));
        }
        to.write_all(&buffer[..n])?;
        left -= n as u64;
        if !on(n as u64) {
            return Err(BuildError::Stopped);
        }
    }
    if file.read(&mut buffer[..1])? != 0 {
        return Err(BuildError::Changed(from.rel.clone()));
    }
    let rest = (from.size.next_multiple_of(SECTOR) - from.size) as usize;
    to.write_all(&[0u8; SECTOR as usize][..rest])?;
    Ok(())
}

/// Every file is read once. The folder is left alone, and an image that is not finished is taken away.
pub fn build(game: &GameFolder, out: &Path, on: Tick) -> Result<BuiltPackage, BuildError> {
    if out.exists() {
        return Err(BuildError::Exists(out.to_path_buf()));
    }
    let mut start = [0u8; 4];
    File::open(game.game_dir.join("USRDIR/EBOOT.BIN"))?.read_exact(&mut start)?;
    if &start != b"SCE\0" && &start != b"\x7fELF" {
        return Err(BuildError::BadExecutable);
    }
    let tree = tree(game)?;
    let (head, _, size) = plan(&tree, &game.title_id)?;
    crate::pkg::forget_old_parts(out);
    let temp: PathBuf = crate::pkg::temp_path(out);
    let file = OpenOptions::new().write(true).create_new(true).open(&temp)?;
    let made = (|| {
        let mut to = BufWriter::with_capacity(1 << 20, file);
        to.write_all(&head)?;
        let mut buffer = vec![0u8; 1 << 20];
        for one in &tree.files {
            copy(one, &mut to, &mut buffer, on)?;
        }
        to.flush()?;
        if fs::metadata(&temp)?.len() != size {
            return Err(BuildError::Changed(game.title.clone()));
        }
        if out.exists() {
            return Err(BuildError::Exists(out.to_path_buf()));
        }
        fs::rename(&temp, out).map_err(|e: io::Error| e.into())
    })();
    if let Err(e) = made {
        let _ = fs::remove_file(&temp);
        return Err(e);
    }
    Ok(BuiltPackage {
        path: out.to_path_buf(),
        bytes: size,
        content_id: game.content_id.clone(),
        title: game.title.clone(),
        title_id: game.title_id.clone(),
        files: tree.files.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::iso::{self, Bytes, System};

    fn be32(b: &[u8], at: usize) -> u64 {
        u64::from(u32::from_be_bytes(b[at..at + 4].try_into().unwrap()))
    }

    /// All files below a folder of the image, read the way the PS3 does: the numbers in its order.
    fn read(
        all: &[u8],
        (sector, size): (u64, u64),
        wide: bool,
        at: &str,
        out: &mut BTreeMap<String, Vec<u8>>,
    ) {
        let list = &all[(sector * SECTOR) as usize..][..size as usize];
        for part in list.chunks(SECTOR as usize) {
            let mut n = 0;
            while n < part.len() && part[n] != 0 {
                let r = &part[n..n + usize::from(part[n])];
                n += r.len();
                let name = &r[33..33 + usize::from(r[32])];
                if name.len() == 1 && name[0] < 2 {
                    continue;
                }
                let name = if wide {
                    let units: Vec<u16> =
                        name.chunks(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
                    String::from_utf16(&units).unwrap()
                } else {
                    String::from_utf8(name.to_vec()).unwrap()
                };
                let place = (be32(r, 6), be32(r, 14));
                assert_eq!(&r[2..6], (place.0 as u32).to_le_bytes());
                let path = format!("{at}{}", name.trim_end_matches(";1"));
                if r[25] & 2 != 0 {
                    read(all, place, wide, &format!("{path}/"), out);
                } else {
                    let data = &all[(place.0 * SECTOR) as usize..][..place.1 as usize];
                    out.entry(path).or_default().extend_from_slice(data);
                }
            }
        }
    }

    struct Mem(Vec<u8>);
    impl Bytes for Mem {
        async fn read(&mut self, at: u64, length: usize) -> io::Result<Vec<u8>> {
            Ok(self.0.iter().skip(at as usize).take(length).copied().collect())
        }
    }

    fn game(dir: &Path) -> BTreeMap<String, Vec<u8>> {
        let mut files = BTreeMap::new();
        let sfo = iso::tests::sfo(&[
            ("CATEGORY", "DG"),
            ("TITLE", "Test Game"),
            ("TITLE_ID", "TEST00001"),
        ]);
        let mut program = b"SCE\0".to_vec();
        program.resize(5000, 7);
        for (name, data) in [
            ("PS3_DISC.SFB", b".SFB".to_vec()),
            ("PS3_GAME/PARAM.SFO", sfo),
            ("PS3_GAME/USRDIR/EBOOT.BIN", program),
            ("PS3_GAME/USRDIR/defaultSettings.cxml", vec![1; 2048]),
            ("PS3_GAME/USRDIR/nothing.dat", Vec::new()),
            ("PS3_GAME/USRDIR/A/x.bin", vec![2; 2049]),
            ("PS3_GAME/USRDIR/A-B/x.bin", vec![3; 1]),
            ("PS3_EXTRA/D000/DATA000.PKG", vec![4; 10]),
        ] {
            files.insert(name.to_string(), data);
        }
        // More than fits into one sector of a folder's list.
        for n in 0..90 {
            files.insert(
                format!("PS3_GAME/USRDIR/data/Some long file name {n:03}.arc"),
                vec![n; 30],
            );
        }
        for (name, data) in &files {
            let path = dir.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, data).unwrap();
        }
        fs::create_dir_all(dir.join("PS3_UPDATE")).unwrap();
        fs::write(dir.join("PS3_UPDATE/PS3UPDAT.PUP"), b"no").unwrap();
        fs::write(dir.join("PS3_GAME/USRDIR/.DS_Store"), b"no").unwrap();
        fs::write(dir.join("notes.txt"), b"no").unwrap();
        files
    }

    #[tokio::test]
    async fn an_image_has_every_file_of_the_disc() {
        let dir = tempfile::tempdir().unwrap();
        let files = game(dir.path());
        let found = disc::inspect(dir.path()).unwrap();
        let out = dir.path().join("TEST00001.iso");
        let mut count = 0;
        assert!(matches!(build(&found, &out, &mut |_| false), Err(BuildError::Stopped)));
        assert!(!fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains(".iso")));
        let made = build(&found, &out, &mut |n| {
            count += n;
            true
        })
        .unwrap();
        let all = fs::read(&out).unwrap();
        assert_eq!((made.files, made.bytes), (files.len(), all.len() as u64));
        assert_eq!(count, bytes(&found).unwrap());
        assert_eq!(all.len() as u64, be32(&all, 16 * 2048 + 84) * SECTOR);
        assert_eq!((be32(&all, 0), be32(&all, 12)), (1, all.len() as u64 / SECTOR - 1));
        assert!(all[2048..].starts_with(b"PlayStation3\0\0\0\0TEST-00001 "));
        for (sector, wide) in [(16, false), (17, true)] {
            let root = sector * 2048 + 156;
            let mut inside = BTreeMap::new();
            read(&all, (be32(&all, root + 6), be32(&all, root + 14)), wide, "", &mut inside);
            let expected: BTreeMap<String, Vec<u8>> = files
                .iter()
                .map(|(n, d)| (if wide { n.clone() } else { n.to_ascii_uppercase() }, d.clone()))
                .collect();
            assert_eq!(inside, expected);
        }
        let info = iso::look(&mut Mem(all)).await.unwrap().unwrap();
        assert_eq!(
            (info.system, info.id.as_deref(), info.encrypted),
            (System::Ps3, Some("TEST00001"), false)
        );
        assert!(matches!(build(&found, &out, &mut |_| true), Err(BuildError::Exists(_))));
        // PS3_GAME by itself: what lies around it stays out.
        fs::rename(dir.path().join("PS3_GAME"), dir.path().join("Mine")).unwrap();
        let alone = disc::inspect(&dir.path().join("Mine")).unwrap();
        assert!(parts(&alone).unwrap().1.iter().all(|f| f.rel.starts_with("PS3_GAME/")));
    }

    #[test]
    fn a_file_over_4_gb_has_several_records() {
        let file = |rel: &str, size| PayloadFile { rel: rel.into(), path: PathBuf::new(), size };
        let folders = vec![Folder { files: vec![0, 1], ..Folder::default() }];
        let tree = Tree { folders, files: vec![file("a.psarc", MOST + 5000), file("b", 1)] };
        let (head, places, size) = plan(&tree, "TEST00001").unwrap();
        assert_eq!(places[1] - places[0], MOST / SECTOR + 3);
        assert_eq!(size, (places[1] + 1) * SECTOR);
        let root = be32(&head, 16 * 2048 + 156 + 6) * SECTOR;
        let list = &head[root as usize + 68..];
        let next = &list[usize::from(list[0])..];
        assert_eq!((be32(list, 6), be32(list, 14), list[25]), (places[0], MOST, 0x80));
        assert_eq!((be32(next, 6), be32(next, 14), next[25]), (places[0] + MOST / SECTOR, 5000, 0));
    }

    #[test]
    fn two_names_that_are_one_on_the_ps3() {
        let dir = tempfile::tempdir().unwrap();
        game(dir.path());
        let mut found = disc::inspect(dir.path()).unwrap();
        fs::write(dir.path().join("PS3_GAME/USRDIR/\u{e9}.bin"), b"1").unwrap();
        assert!(matches!(
            build(&found, &dir.path().join("x.iso"), &mut |_| true),
            Err(BuildError::BadName(_))
        ));
        found.game_dir = dir.path().join("PS3_EXTRA");
        assert!(build(&found, &dir.path().join("x.iso"), &mut |_| true).is_err());
    }
}
