//! What a disc image is: which system it is for, its title and picture. Reads a few sectors of it, here or on the PS3.
//! ISO 9660: the volume is described in sector 16, a folder is a list of records.

use std::io;

use crate::pkg::sfo_text;

pub const SECTOR: u64 = 2048;
/// PS1 images, and some PS2 ones, have whole CD sectors.
const RAW: u64 = 2352;
const LARGEST_FOLDER: u64 = 256 * 1024;
const LARGEST_FILE: u64 = 4 << 20;

/// Where the bytes of an image come from. At its end there may be fewer than asked for.
#[allow(async_fn_in_trait)]
pub trait Bytes {
    async fn read(&mut self, at: u64, length: usize) -> io::Result<Vec<u8>>;
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum System {
    Ps3,
    Ps2,
    Ps1,
    Dvd,
    Bd,
    #[default]
    Unknown,
}

impl System {
    /// The word for it in our helper's XDISC.
    pub fn word(self) -> Option<&'static str> {
        Some(match self {
            Self::Ps3 => "ps3",
            Self::Ps2 => "ps2",
            Self::Ps1 => "ps1",
            Self::Dvd => "dvd",
            Self::Bd => "bd",
            Self::Unknown => return None,
        })
    }

    /// Where such images are kept on a PS3's drive. webMAN MOD and others look there too.
    pub fn folder(self) -> &'static str {
        match self {
            Self::Ps3 | Self::Unknown => "PS3ISO",
            Self::Ps2 => "PS2ISO",
            Self::Ps1 => "PSXISO",
            Self::Dvd => "DVDISO",
            Self::Bd => "BDISO",
        }
    }

    pub const ALL: [System; 5] = [Self::Ps3, Self::Ps2, Self::Ps1, Self::Dvd, Self::Bd];
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Info {
    pub system: System,
    pub id: Option<String>,
    pub title: Option<String>,
    pub version: Option<String>,
    /// A PS3 disc copied as it is: without its key nobody can start it.
    pub encrypted: bool,
    #[serde(skip)]
    pub picture: Option<Vec<u8>>,
}

struct Record {
    name: String,
    dir: bool,
    sector: u64,
    size: u64,
}

struct Image<'a, B> {
    from: &'a mut B,
    /// The size of a sector, and where its data starts.
    sector: u64,
    skip: u64,
}

impl<B: Bytes> Image<'_, B> {
    async fn data(&mut self, sector: u64, size: u64) -> io::Result<Vec<u8>> {
        if self.sector == SECTOR {
            let mut all = self.from.read(sector * SECTOR, size as usize).await?;
            all.truncate(size as usize);
            return Ok(all);
        }
        let count = size.div_ceil(SECTOR);
        let raw = self.from.read(sector * self.sector, (count * self.sector) as usize).await?;
        let mut all = Vec::with_capacity(size as usize);
        for one in raw.chunks(self.sector as usize) {
            let end = one.len().min((self.skip + SECTOR) as usize);
            all.extend_from_slice(one.get(self.skip as usize..end).unwrap_or_default());
        }
        all.truncate(size as usize);
        Ok(all)
    }

    async fn folder(&mut self, sector: u64, size: u64) -> io::Result<Vec<Record>> {
        let data = self.data(sector, size.min(LARGEST_FOLDER)).await?;
        let mut found = Vec::new();
        // A record never crosses into the next sector; the rest of one is zeros.
        for part in data.chunks(SECTOR as usize) {
            let mut rest = part;
            while let Some(record) = rest.first().map(|n| usize::from(*n)).filter(|n| *n >= 34) {
                let Some(now) = rest.get(..record) else { break };
                found.extend(record_of(now));
                rest = &rest[record..];
            }
        }
        Ok(found)
    }

    async fn file(
        &mut self,
        files: &[Record],
        name: &str,
        most: u64,
    ) -> io::Result<Option<Vec<u8>>> {
        match files.iter().find(|r| !r.dir && r.name.eq_ignore_ascii_case(name)) {
            Some(r) => self.data(r.sector, r.size.min(most)).await.map(Some),
            None => Ok(None),
        }
    }
}

fn le32(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?)))
}

fn record_of(b: &[u8]) -> Option<Record> {
    let length = usize::from(*b.get(32)?);
    let name = String::from_utf8_lossy(b.get(33..33 + length)?);
    let name = name.split(';').next()?.trim_end_matches('.').to_string();
    let plain = !name.is_empty() && !name.starts_with(['\0', '\x01']);
    plain.then_some(Record {
        name,
        dir: b.get(25)? & 2 != 0,
        sector: le32(b, 2)?,
        size: le32(b, 10)?,
    })
}

/// `BOOT2 = cdrom0:\SLUS_200.02;1`: the PS2; `BOOT = cdrom:\...`: the PS1.
fn boot_line(text: &str) -> Option<(System, Option<String>)> {
    let line = text.lines().find(|l| l.trim_start().to_ascii_uppercase().starts_with("BOOT"))?;
    let (key, value) = line.split_once('=')?;
    let system = if key.trim().eq_ignore_ascii_case("BOOT2") { System::Ps2 } else { System::Ps1 };
    let name = value.trim().rsplit(['\\', '/', ':']).next()?.split(';').next()?;
    let id: String = name.chars().filter(char::is_ascii_alphanumeric).collect();
    let good =
        id.len() == 9 && id.is_char_boundary(4) && id[4..].bytes().all(|b| b.is_ascii_digit());
    Some((system, good.then(|| id.to_ascii_uppercase())))
}

/// `None`: this is not a disc image that PS3Upload can read. (A film's Blu-ray often is not ISO 9660.)
pub async fn look(from: &mut impl Bytes) -> io::Result<Option<Info>> {
    let is_volume = |b: &[u8]| b.first() == Some(&1) && b.get(1..6) == Some(b"CD001");
    let mut image = Image { from, sector: SECTOR, skip: 0 };
    let mut volume = image.data(16, SECTOR).await?;
    for skip in [24, 16] {
        if !is_volume(&volume) {
            (image.sector, image.skip) = (RAW, skip);
            volume = image.data(16, SECTOR).await?;
        }
    }
    if !is_volume(&volume) {
        return Ok(None);
    }
    let Some((sector, size)) = le32(&volume, 156 + 2).zip(le32(&volume, 156 + 10)) else {
        return Ok(None);
    };
    let top = image.folder(sector, size).await?;
    let has = |name: &str| top.iter().any(|r| r.dir && r.name.eq_ignore_ascii_case(name));
    if let Some(game) = top.iter().find(|r| r.dir && r.name == "PS3_GAME") {
        let files = image.folder(game.sector, game.size).await?;
        let sfo = image.file(&files, "PARAM.SFO", 64 * 1024).await?.unwrap_or_default();
        let line = |key: &str| {
            sfo_text(&sfo, key).map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
        };
        let picture = image.file(&files, "ICON0.PNG", LARGEST_FILE).await?;
        let mut encrypted = false;
        if let Some(program) = files.iter().find(|r| r.dir && r.name == "USRDIR") {
            let inside = image.folder(program.sector, program.size).await?;
            if let Some(start) = image.file(&inside, "EBOOT.BIN", 4).await? {
                // A signed program, or a plain one that somebody put there.
                encrypted = start.len() == 4 && start != b"SCE\0" && start != b"\x7fELF";
            }
        }
        return Ok(Some(Info {
            system: System::Ps3,
            id: line("TITLE_ID"),
            title: line("TITLE"),
            version: line("APP_VER").or_else(|| line("VERSION")),
            encrypted,
            picture: picture.filter(|p| p.starts_with(b"\x89PNG\r\n\x1a\n")),
        }));
    }
    if let Some(text) = image.file(&top, "SYSTEM.CNF", 4096).await? {
        if let Some((system, id)) = boot_line(&String::from_utf8_lossy(&text)) {
            return Ok(Some(Info { system, id, ..Info::default() }));
        }
    }
    // The first PS1 discs have no SYSTEM.CNF, only the program.
    if image.sector == RAW && top.iter().any(|r| r.name.eq_ignore_ascii_case("PSX.EXE")) {
        return Ok(Some(Info { system: System::Ps1, ..Info::default() }));
    }
    let system = if has("BDMV") {
        System::Bd
    } else if has("VIDEO_TS") {
        System::Dvd
    } else {
        System::Unknown
    };
    Ok(Some(Info { system, ..Info::default() }))
}

/// Where the tracks of a CD start, from its .cue: the first has the game, the others music. The PS3 wants them counted
/// from the start of the one file they are in.
pub fn tracks(cue: &str) -> Result<Vec<u32>, String> {
    let mut found = Vec::new();
    let mut files = 0;
    for line in cue.lines() {
        let words: Vec<&str> = line.split_whitespace().collect();
        match words[..] {
            ["FILE", ..] => files += 1,
            ["INDEX", "01", at] => {
                let parts: Vec<u32> = at.split(':').filter_map(|n| n.parse().ok()).collect();
                let [minutes, seconds, frames] = parts[..] else {
                    return Err("This .cue file cannot be read".into());
                };
                let at = minutes.checked_mul(60).and_then(|m| m.checked_add(seconds));
                let at = at.and_then(|s| s.checked_mul(75)).and_then(|s| s.checked_add(frames));
                found.push(at.ok_or("This .cue file cannot be read")?);
            }
            _ => {}
        }
    }
    if files > 1 {
        return Err("This disc has a file for every track. The PS3 needs all of them in one".into());
    }
    if found.is_empty() || found.len() > 99 || !found.is_sorted() {
        return Err("This .cue file cannot be read".into());
    }
    found[0] = 0;
    Ok(found)
}

#[cfg(test)]
pub mod tests {
    use super::*;

    impl Bytes for Vec<u8> {
        async fn read(&mut self, at: u64, length: usize) -> io::Result<Vec<u8>> {
            let at = (at as usize).min(self.len());
            Ok(self[at..(at + length).min(self.len())].to_vec())
        }
    }

    /// A small image: `("A/B.TXT", data)`. Folders come before what is in them.
    pub fn image(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut folders = vec![String::new()];
        for (path, _) in files {
            let mut at = 0;
            while let Some(n) = path[at..].find('/') {
                at += n;
                if !folders.contains(&path[..at].to_string()) {
                    folders.push(path[..at].to_string());
                }
                at += 1;
            }
        }
        let mut out = vec![0u8; (20 + folders.len()) * 2048];
        let mut places = Vec::new();
        for (_, data) in files {
            places.push((out.len() / 2048, data.len()));
            out.extend_from_slice(data);
            out.resize(out.len().next_multiple_of(2048), 0);
        }
        let record = |name: &str, dir: bool, (sector, size): (usize, usize)| {
            let mut r = vec![0u8; 33];
            r[2..6].copy_from_slice(&(sector as u32).to_le_bytes());
            r[10..14].copy_from_slice(&(size as u32).to_le_bytes());
            r[25] = if dir { 2 } else { 0 };
            let name = if dir { name.to_string() } else { format!("{name};1") };
            r[32] = name.len() as u8;
            r.extend_from_slice(name.as_bytes());
            r.resize(r.len().next_multiple_of(2), 0);
            r[0] = r.len() as u8;
            r
        };
        for (i, folder) in folders.iter().enumerate() {
            let mut list =
                [record("\0", true, (20 + i, 2048)), record("\x01", true, (20, 2048))].concat();
            let inside = |path: &str| {
                let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
                (parent == folder && !path.is_empty()).then(|| name.to_string())
            };
            for (n, sub) in folders.iter().enumerate() {
                list.extend(
                    inside(sub).map(|name| record(&name, true, (20 + n, 2048))).unwrap_or_default(),
                );
            }
            for ((path, _), place) in files.iter().zip(&places) {
                list.extend(
                    inside(path).map(|name| record(&name, false, *place)).unwrap_or_default(),
                );
            }
            assert!(list.len() <= 2048);
            out[(20 + i) * 2048..][..list.len()].copy_from_slice(&list);
        }
        out[16 * 2048..][..6].copy_from_slice(b"\x01CD001");
        let root = record("\0", true, (20, 2048));
        out[16 * 2048 + 156..][..root.len()].copy_from_slice(&root);
        out
    }

    fn raw(plain: &[u8], skip: usize) -> Vec<u8> {
        let mut out = Vec::new();
        for sector in plain.chunks(2048) {
            out.extend(vec![0xEE; skip]);
            out.extend_from_slice(sector);
            out.extend(vec![0xEE; 2352 - 2048 - skip]);
        }
        out
    }

    pub fn sfo(values: &[(&str, &str)]) -> Vec<u8> {
        let (mut keys, mut texts, mut rows) = (Vec::new(), Vec::new(), Vec::new());
        for (key, text) in values {
            rows.extend((keys.len() as u16).to_le_bytes());
            rows.extend(0x0204u16.to_le_bytes());
            for n in [text.len() as u32 + 1, text.len() as u32 + 1, texts.len() as u32] {
                rows.extend(n.to_le_bytes());
            }
            keys.extend([key.as_bytes(), b"\0"].concat());
            texts.extend([text.as_bytes(), b"\0"].concat());
        }
        let (at, count) = (20 + rows.len() as u32, values.len() as u32);
        let numbers = [0x101, at, at + keys.len() as u32, count].map(u32::to_le_bytes).concat();
        [&b"\0PSF"[..], &numbers, &rows, &keys, &texts].concat()
    }

    #[tokio::test]
    async fn knows_every_kind() {
        let sfo = sfo(&[("TITLE", "A Game\nTwo"), ("TITLE_ID", "BLUS30000"), ("APP_VER", "01.00")]);
        let png = b"\x89PNG\r\n\x1a\nrest";
        let ps3 = |start: &'static [u8]| {
            image(&[
                ("PS3_GAME/PARAM.SFO", &sfo[..]),
                ("PS3_GAME/ICON0.PNG", &png[..]),
                ("PS3_GAME/USRDIR/EBOOT.BIN", start),
            ])
        };
        let info = look(&mut ps3(b"SCE\0more")).await.unwrap().unwrap();
        assert_eq!((info.system, info.encrypted), (System::Ps3, false));
        assert_eq!(info.title.as_deref(), Some("A Game Two"));
        assert_eq!(info.id.as_deref(), Some("BLUS30000"));
        assert_eq!(info.picture.as_deref(), Some(&png[..]));
        assert!(look(&mut ps3(b"\x8a\x12\x00\x99")).await.unwrap().unwrap().encrypted);

        let ps2 = image(&[("SYSTEM.CNF", b"BOOT2 = cdrom0:\\SLUS_200.02;1\r\nVER = 1.00\r\n")]);
        let ps1 = image(&[("SYSTEM.CNF", b"BOOT=cdrom:\\SCES_000.67;1\r\n")]);
        for (mut bytes, system, id) in [
            (ps2.clone(), System::Ps2, "SLUS20002"),
            (raw(&ps2, 24), System::Ps2, "SLUS20002"),
            (raw(&ps1, 24), System::Ps1, "SCES00067"),
            (raw(&ps1, 16), System::Ps1, "SCES00067"),
        ] {
            let info = look(&mut bytes).await.unwrap().unwrap();
            assert_eq!((info.system, info.id.as_deref()), (system, Some(id)));
        }
        let film = look(&mut image(&[("VIDEO_TS/A.IFO", b"x")])).await.unwrap().unwrap();
        assert_eq!(film.system, System::Dvd);
        let other = look(&mut image(&[("README", b"x")])).await.unwrap().unwrap();
        assert_eq!(other.system, System::Unknown);
        for mut no in [vec![], vec![0u8; 100], vec![0xFFu8; 60_000]] {
            assert_eq!(look(&mut no).await.unwrap(), None);
        }
        // Whatever is in it, it must not crash.
        let mut odd = ps2;
        for i in 20 * 2048..20 * 2048 + 200 {
            odd[i] ^= 0xFF;
            let _ = look(&mut odd).await.unwrap();
        }
    }

    #[test]
    fn reads_cue_files() {
        let one = "FILE \"a b.bin\" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n    INDEX 00 01:00:00\n    INDEX 01 01:02:10\n";
        assert_eq!(tracks(one).unwrap(), [0, 62 * 75 + 10]);
        assert!(tracks(&format!("{one}{one}")).unwrap_err().contains("every track"));
        for bad in [
            "",
            "FILE a\nINDEX 01 x",
            "FILE a\nINDEX 01 00:00:00\nINDEX 01 00:09:00\nINDEX 01 00:01:00",
        ] {
            assert!(tracks(bad).is_err(), "{bad}");
        }
    }
}
