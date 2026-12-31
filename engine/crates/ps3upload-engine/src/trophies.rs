//! The trophies of the PS3's users, only read. TROPCONF.SFM (or TROP.SFM) says in XML which ones a game has, TROPUSR.DAT which
//! of them were earned. The format was checked with a real PS3's files (2026-12-31), where none was earned yet.

use ps3upload_core::ftp::{Ftp, FtpError};
use serde::Serialize;

use crate::library;

const MOST: u64 = 2 << 20;
/// From the year 1 to 1970, in milliseconds.
const TO_1970: u64 = 62_135_596_800_000;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Trophy {
    pub id: u32,
    /// `bronze`, `silver`, `gold` or `platinum`.
    pub grade: &'static str,
    /// A secret until it is earned.
    pub hidden: bool,
    pub name: String,
    pub detail: String,
    pub earned: bool,
    /// In milliseconds since 1970, by the PS3's clock.
    pub at: Option<u64>,
    pub picture: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Set {
    pub user: String,
    pub title: String,
    pub trophies: Vec<Trophy>,
}

fn plain(text: &str) -> String {
    let text = text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"");
    text.replace("&apos;", "'").replace("&amp;", "&").trim().to_string()
}

fn between<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    let from = text.find(&format!("<{tag}>"))? + tag.len() + 2;
    Some(&text[from..from + text[from..].find(&format!("</{tag}>"))?])
}

/// The game's name and its trophies.
fn list(sfm: &[u8], folder: &str) -> Option<(String, Vec<Trophy>)> {
    let text = String::from_utf8_lossy(sfm);
    let xml = &text[text.find("<trophyconf")?..];
    let title = plain(between(xml, "title-name")?);
    let all = xml.split("<trophy ").skip(1).filter_map(|part| {
        let (head, body) = part.split_once('>')?;
        let value = |name: &str| {
            let at = head.find(&format!("{name}=\""))? + name.len() + 2;
            head[at..].split('"').next()
        };
        let id: u32 = value("id")?.parse().ok()?;
        let grade = match value("ttype")? {
            "P" => "platinum",
            "G" => "gold",
            "S" => "silver",
            _ => "bronze",
        };
        let body = body.split("</trophy>").next()?;
        let word = |tag| between(body, tag).map(plain).unwrap_or_default();
        Some(Trophy {
            id,
            grade,
            hidden: value("hidden") == Some("yes"),
            name: word("name"),
            detail: word("detail"),
            earned: false,
            at: None,
            picture: format!("{folder}/TROP{id:03}.PNG"),
        })
    });
    Some((title, all.collect()))
}

/// Which ones were earned, and when.
fn earned(dat: &[u8]) -> Vec<(u32, Option<u64>)> {
    let u32_at = |at: usize| Some(u32::from_be_bytes(dat.get(at..at + 4)?.try_into().ok()?));
    let u64_at = |at: usize| Some(u64::from_be_bytes(dat.get(at..at + 8)?.try_into().ok()?));
    if u32_at(0) != Some(0x818F_54AD) {
        return Vec::new();
    }
    let tables = u32_at(8).unwrap_or(0).min(64) as usize;
    let mut found = Vec::new();
    for table in (0..tables).map(|n| 48 + 32 * n) {
        // The sixth kind has one entry for each trophy.
        if u32_at(table) != Some(6) {
            continue;
        }
        let (Some(size), Some(count), Some(from)) =
            (u32_at(table + 4), u32_at(table + 12), u64_at(table + 16))
        else {
            break;
        };
        let Ok(from) = usize::try_from(from) else { break };
        for n in 0..count.min(1024) as usize {
            let Some(at) = from.checked_add(n * (size as usize + 16)) else { break };
            if at >= dat.len() {
                break;
            }
            let (Some(id), Some(state)) = (u32_at(at + 16), u32_at(at + 20)) else { break };
            if state != 0 {
                let micros = u64_at(at + 32).filter(|t| *t > 0).or_else(|| u64_at(at + 40));
                let ms = micros.and_then(|t| (t / 1000).checked_sub(TO_1970));
                found.push((id, ms.filter(|ms| *ms > 0)));
            }
        }
    }
    found
}

/// Whether two names are of the same game: `Minecraft: PlayStation®3 Edition` and `MINECRAFT PlayStation 3 Edition`.
fn same(a: &str, b: &str) -> bool {
    let bare =
        |t: &str| t.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
    let (a, b) = (bare(a), bare(b));
    !a.is_empty() && a == b
}

/// The trophies of the game with this name, for each user who has them.
pub async fn of(ftp: &mut Ftp, title: &str) -> Result<Vec<Set>, FtpError> {
    let mut sets = Vec::new();
    for user in library::users(ftp).await? {
        let top = format!("/dev_hdd0/home/{user}/trophy");
        let folders = ftp.list(&top).await?.map(|l| l.entries).unwrap_or_default();
        for e in folders.iter().filter(|e| e.dir && e.name.starts_with("NPWR")) {
            let folder = format!("{top}/{}", e.name);
            let conf = library::small(ftp, &format!("{folder}/TROPCONF.SFM"), MOST).await?;
            let Some((name, mut trophies)) = conf.as_deref().and_then(|c| list(c, &folder)) else {
                continue;
            };
            if !same(&name, title) {
                continue;
            }
            // The names may be in the other file alone.
            if trophies.iter().all(|t| t.name.is_empty()) {
                let words = library::small(ftp, &format!("{folder}/TROP.SFM"), MOST).await?;
                if let Some((_, named)) = words.as_deref().and_then(|w| list(w, &folder)) {
                    trophies = named;
                }
            }
            let dat = library::small(ftp, &format!("{folder}/TROPUSR.DAT"), MOST).await?;
            for (id, at) in earned(&dat.unwrap_or_default()) {
                if let Some(t) = trophies.iter_mut().find(|t| t.id == id) {
                    (t.earned, t.at) = (true, at);
                }
            }
            sets.push(Set { user: user.clone(), title: name, trophies });
        }
    }
    Ok(sets)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SFM: &[u8] = b"\0\0sig<trophyconf version=\"1.1\"><title-name>A &amp; B</title-name>
        <trophy id=\"000\" hidden=\"no\" ttype=\"P\" pid=\"-1\"><name>All</name><detail>Get &lt;all&gt;</detail></trophy>
        <trophy id=\"001\" hidden=\"yes\" ttype=\"B\" pid=\"000\"><name>One</name><detail>x</detail></trophy></trophyconf>\0\0";

    fn dat(states: &[(u32, u64)]) -> Vec<u8> {
        let mut d = vec![0; 48];
        d[..4].copy_from_slice(&0x818F_54AD_u32.to_be_bytes());
        d[8..12].copy_from_slice(&1u32.to_be_bytes());
        for v in [6, 0x60, 1, states.len() as u32] {
            d.extend(u32::to_be_bytes(v));
        }
        d.extend(80u64.to_be_bytes());
        d.extend([0; 8]);
        for (n, (state, time)) in states.iter().enumerate() {
            let mut e = vec![0; 0x70];
            e[16..20].copy_from_slice(&(n as u32).to_be_bytes());
            e[20..24].copy_from_slice(&state.to_be_bytes());
            e[32..40].copy_from_slice(&time.to_be_bytes());
            d.extend(e);
        }
        d
    }

    #[test]
    fn reads_the_list() {
        let (title, all) = list(SFM, "/t").unwrap();
        assert_eq!((title.as_str(), all.len()), ("A & B", 2));
        assert_eq!(
            (all[0].grade, all[0].detail.as_str(), all[0].hidden),
            ("platinum", "Get <all>", false)
        );
        assert_eq!(
            (all[1].id, all[1].hidden, all[1].picture.as_str()),
            (1, true, "/t/TROP001.PNG")
        );
        assert!(list(b"nothing", "").is_none());
    }

    #[test]
    fn reads_what_was_earned() {
        let at = (TO_1970 + 1_798_000_000_000) * 1000;
        assert_eq!(
            earned(&dat(&[(0, 0), (1, at), (1, 0)])),
            [(1, Some(1_798_000_000_000)), (2, None)]
        );
        let whole = dat(&[(1, at)]);
        for cut in 0..whole.len() {
            earned(&whole[..cut]); // never a crash, whatever is missing
        }
        let mut wild = whole;
        wild[64..72].copy_from_slice(&u64::MAX.to_be_bytes());
        assert!(earned(&wild).is_empty());
    }

    #[test]
    fn knows_a_game_by_its_name() {
        assert!(same("Minecraft: PlayStation®3 Edition", "MINECRAFT PlayStation 3 Edition"));
        assert!(!same("A", "B") && !same("™", "®"));
    }
}
