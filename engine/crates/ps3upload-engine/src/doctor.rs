//! "Why does it not start?" Looks at everything about one game that can be known from outside.

use ps3upload_core::ftp::{Ftp, FtpError};
use ps3upload_core::iso::System;
use ps3upload_core::paths;
use serde::Serialize;

use crate::{discs, games, library};

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Ok,
    /// Worth knowing.
    Hint,
    Bad,
}

/// `what` is a word the page has a text for, `detail` what goes into it.
#[derive(Debug, PartialEq, Serialize)]
pub struct Finding {
    pub what: &'static str,
    pub level: Level,
    pub detail: Option<String>,
}

fn say(what: &'static str, level: Level, detail: Option<String>) -> Finding {
    Finding { what, level, detail }
}

/// A game writes its data and saves there.
const ROOM: u64 = 1 << 30;

/// `4.93` as a number that can be compared.
fn number(version: &str) -> Option<u32> {
    let (major, minor) = version.trim().split_once('.')?;
    let minor: String =
        minor.chars().take_while(char::is_ascii_digit).chain("00".chars()).take(2).collect();
    Some(major.parse::<u32>().ok()? * 100 + minor.parse::<u32>().ok()?)
}

/// The PS3's own file about itself: `release:04.9300:`.
fn system_of(text: &str) -> Option<String> {
    let release = text.lines().find_map(|l| l.trim().strip_prefix("release:"))?;
    Some(games::system_version(release.trim_end_matches(':')))
}

/// The parts of `a.iso.0` that should be there and are not, by what is in the folder.
fn missing_part(name: &str, there: &[String]) -> Option<String> {
    let (stem, first) = name.rsplit_once('.')?;
    if first != "0" {
        return None;
    }
    let part = |n: usize| format!("{stem}.{n}");
    let last = (0..100).rev().find(|n| there.contains(&part(*n)))?;
    (0..last).map(part).find(|p| !there.contains(p)).or_else(|| (last == 0).then(|| part(1)))
}

pub async fn look(ftp: &mut Ftp, path: &str) -> Result<Vec<Finding>, FtpError> {
    let mut all = Vec::new();
    let version = library::small(ftp, "/dev_flash/vsh/etc/version.txt", 4096).await.ok().flatten();
    let system = version.and_then(|v| system_of(&String::from_utf8_lossy(&v)));
    if let Some(system_there) = discs::system_of(path) {
        let ps3 = system_there == System::Ps3;
        let folder = paths::parent(path);
        let entries = ftp.list(folder).await?.map(|l| l.entries).unwrap_or_default();
        let names: Vec<_> = entries.iter().map(|e| e.name.clone()).collect();
        let name = paths::name(path);
        let Some(file) = entries.iter().find(|e| e.name == name) else {
            return Ok(vec![say("gone", Level::Bad, None)]);
        };
        if file.size == 0 {
            all.push(say("empty", Level::Bad, None));
        } else if let Some(part) = missing_part(name, &names) {
            all.push(say("part", Level::Bad, Some(part)));
        } else {
            match discs::look_there(ftp, path, file.size, &file.modified).await {
                Ok(info) if info.encrypted => all.push(say("encrypted", Level::Bad, None)),
                // Films cannot all be read here.
                Ok(info) if ps3 && info.system != System::Ps3 => {
                    all.push(say("unreadable", Level::Bad, None));
                }
                Ok(info) => {
                    all.push(say("disc", Level::Ok, info.title));
                }
                Err(_) => all.push(say("unreadable", Level::Bad, None)),
            }
        }
    } else {
        let Some(details) = games::details(ftp, path).await? else {
            return Ok(vec![say("sfo", Level::Bad, None)]);
        };
        let program = format!("{path}/USRDIR/EBOOT.BIN");
        if details.category.as_deref() == Some("GD") {
            all.push(say("update", Level::Hint, None));
        } else {
            let start = match ftp.size(&program).await? {
                None => None,
                Some(_) => Some(ftp.part(&program, 0, 4).await?),
            };
            all.push(match start.as_deref() {
                None => say("program", Level::Bad, None),
                Some(b"SCE\0" | b"\x7fELF") => say("starts", Level::Ok, None),
                Some(_) => say("damaged", Level::Bad, None),
            });
        }
        if let (Some(needs), Some(has)) = (&details.needs, &system) {
            let enough = number(has) >= number(needs);
            let level = if enough { Level::Ok } else { Level::Bad };
            let what = if enough { "system" } else { "system_old" };
            all.push(say(what, level, Some(if enough { has.clone() } else { needs.clone() })));
        }
    }
    Ok(all)
}

/// What holds for every game.
pub fn around(free: Option<u64>, warmest: u8, running: Option<&str>) -> Vec<Finding> {
    let mut all = Vec::new();
    match free {
        Some(free) if free < ROOM => all.push(say("room", Level::Bad, Some(free.to_string()))),
        Some(_) => all.push(say("room_ok", Level::Ok, None)),
        None => {}
    }
    if warmest >= 80 {
        all.push(say("hot", Level::Hint, Some(warmest.to_string())));
    }
    if running.is_some_and(|r| r != "menu") {
        all.push(say("busy", Level::Hint, None));
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_systems() {
        assert_eq!(system_of("release:04.9300:\nbuild:1,2:\n").as_deref(), Some("4.93"));
        assert_eq!(system_of("nothing"), None);
        assert!(number("4.93") > number("4.9") && number("4.90") == number("4.9"));
        assert!(number("3.55") < number("4.00") && number("x").is_none());
    }

    #[test]
    fn finds_the_part_that_is_missing() {
        let there = |all: &[&str]| all.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let of = |all: &[&str]| missing_part("a.iso.0", &there(all));
        assert_eq!(of(&["a.iso.0", "a.iso.1", "a.iso.2"]), None);
        assert_eq!(of(&["a.iso.0", "a.iso.2"]).as_deref(), Some("a.iso.1"));
        assert_eq!(of(&["a.iso.0"]).as_deref(), Some("a.iso.1"));
        assert_eq!(missing_part("a.iso", &there(&["a.iso"])), None);
    }

    #[test]
    fn says_what_is_around() {
        let words = |all: Vec<Finding>| all.iter().map(|f| f.what).collect::<Vec<_>>();
        assert_eq!(words(around(Some(5 << 30), 60, Some("menu"))), ["room_ok"]);
        assert_eq!(words(around(Some(5), 85, Some("game"))), ["room", "hot", "busy"]);
    }
}
