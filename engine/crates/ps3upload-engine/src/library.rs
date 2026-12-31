//! The games and the saves on the PS3, told by their PARAM.SFO files.

use std::path::Path;

use ps3upload_core::ftp::{Entry, Ftp, FtpError};
use ps3upload_core::paths;
use ps3upload_core::pkg::sfo_text;
use serde::Serialize;

use crate::walk::UNFINISHED;

pub const GAMES: &str = "/dev_hdd0/game";
const HOME: &str = "/dev_hdd0/home";
pub const SFO: u64 = 64 * 1024;
const PICTURE: u64 = 4 << 20;
/// Where a save goes that a backup takes the place of.
pub const ASIDE: &str = "/dev_hdd0/tmp/ps3upload/saves";
/// Where a backup is collected before it takes the place of the save.
pub const RESTORING: &str = "/dev_hdd0/tmp/ps3upload/restore";

#[derive(Debug, Serialize)]
pub struct Game {
    pub path: String,
    /// The folder's name: BLUS30000, NPUB30000, ...
    pub id: String,
    pub title: String,
    pub version: Option<String>,
    /// `game`, `app`, `data` (an update or what a disc game installed) or `other`.
    pub kind: &'static str,
    pub modified: String,
}

#[derive(Debug, Serialize)]
pub struct Save {
    pub path: String,
    pub user: String,
    pub name: String,
    pub title: String,
    pub detail: Option<String>,
    pub modified: String,
    /// Another one whenever a file of it changed, also when the PS3's clock was reset and says that it is older.
    #[serde(skip)]
    pub mark: String,
}

/// A whole file that should be small; `None` when it is not there or not small.
pub async fn small(ftp: &mut Ftp, path: &str, most: u64) -> Result<Option<Vec<u8>>, FtpError> {
    let Some(size) = ftp.size(path).await?.filter(|s| (1..=most).contains(s)) else {
        return Ok(None);
    };
    let mut down = ftp.retrieve(path, 0).await?;
    let (mut all, mut part) = (Vec::with_capacity(size as usize), [0; 8192]);
    loop {
        match down.read(&mut part).await? {
            0 => break,
            n if (all.len() + n) as u64 > most => break,
            n => all.extend(&part[..n]),
        }
    }
    down.finish().await?;
    Ok(Some(all))
}

async fn folders(ftp: &mut Ftp, path: &str) -> Result<Vec<Entry>, FtpError> {
    let entries = ftp.list(path).await?.map(|l| l.entries).unwrap_or_default();
    Ok(entries.into_iter().filter(|e| e.dir).collect())
}

/// One line: titles may have line breaks.
fn line(sfo: &[u8], key: &str) -> Option<String> {
    let text = sfo_text(sfo, key)?;
    Some(text.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|t| !t.is_empty())
}

pub async fn games(ftp: &mut Ftp) -> Result<Vec<Game>, FtpError> {
    let mut games = Vec::new();
    for entry in folders(ftp, GAMES).await? {
        let path = paths::join(GAMES, &entry.name);
        let sfo = small(ftp, &paths::join(&path, "PARAM.SFO"), SFO).await?.unwrap_or_default();
        let kind = match sfo_text(&sfo, "CATEGORY").as_deref() {
            Some("HG" | "DG" | "1P" | "2P" | "2G" | "PP" | "MN" | "PE") => "game",
            Some("AP" | "AM" | "AV" | "AT" | "HM" | "CB" | "BV" | "WT") => "app",
            Some("GD") => "data",
            _ => "other",
        };
        games.push(Game {
            title: line(&sfo, "TITLE").unwrap_or_else(|| entry.name.clone()),
            version: line(&sfo, "APP_VER").or_else(|| line(&sfo, "VERSION")),
            id: entry.name,
            modified: entry.modified,
            path,
            kind,
        });
    }
    games.sort_by_cached_key(|g| (g.title.to_lowercase(), g.id.clone()));
    Ok(games)
}

/// A photo or video that is on the PS3.
#[derive(Debug, Serialize)]
pub struct Media {
    pub path: String,
    pub name: String,
    pub video: bool,
    pub size: u64,
    pub modified: String,
}

const PHOTOS: &str = "/dev_hdd0/photo";
const VIDEOS: &str = "/dev_hdd0/video";
/// Larger ones are shown without their picture.
pub const PHOTO: u64 = 24 << 20;
const MEDIA_DEPTH: usize = 4;

/// The type of a photo, by its name, when it is in the PS3's folder for them.
pub fn photo_kind(path: &str) -> Option<&'static str> {
    path.strip_prefix(PHOTOS)?.starts_with('/').then(|| image_kind(path))?
}

/// By its ending.
pub fn image_kind(path: &str) -> Option<&'static str> {
    Some(match path.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => return None,
    })
}

fn is_video(name: &str) -> bool {
    let ending = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    ["mp4", "avi", "mkv", "m2ts", "mts", "mpg", "mpeg", "wmv", "mov", "divx"]
        .contains(&ending.as_str())
}

/// The photos and videos on the internal drive, newest first.
pub async fn media(ftp: &mut Ftp) -> Result<Vec<Media>, FtpError> {
    let mut found = Vec::new();
    let mut todo = vec![(PHOTOS.to_string(), 0), (VIDEOS.to_string(), 0)];
    while let Some((folder, depth)) = todo.pop() {
        for entry in ftp.list(&folder).await?.map(|l| l.entries).unwrap_or_default() {
            let path = paths::join(&folder, &entry.name);
            if entry.dir {
                if depth < MEDIA_DEPTH {
                    todo.push((path, depth + 1));
                }
                continue;
            }
            let video = is_video(&entry.name);
            if video || photo_kind(&path).is_some() {
                let Entry { name, size, modified, .. } = entry;
                found.push(Media { path, name, video, size, modified });
            }
        }
    }
    found.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.path.cmp(&b.path)));
    Ok(found)
}

fn saves_of(user: &str) -> String {
    format!("{HOME}/{user}/savedata")
}

fn is_user(name: &str) -> bool {
    name.len() == 8 && name.bytes().all(|b| b.is_ascii_digit())
}

/// The PS3's users, by their folders.
pub async fn users(ftp: &mut Ftp) -> Result<Vec<String>, FtpError> {
    let users = folders(ftp, HOME).await?.into_iter().map(|e| e.name).filter(|n| is_user(n));
    let mut users: Vec<String> = users.collect();
    users.sort();
    Ok(users)
}

pub async fn saves(ftp: &mut Ftp) -> Result<(Vec<String>, Vec<Save>), FtpError> {
    let users = users(ftp).await?;
    let mut saves = Vec::new();
    for user in &users {
        for entry in folders(ftp, &saves_of(user)).await? {
            let path = paths::join(&saves_of(user), &entry.name);
            let sfo = small(ftp, &paths::join(&path, "PARAM.SFO"), SFO).await?.unwrap_or_default();
            // A game that writes into a file of its save does not change the folder's own date.
            let files = ftp.list(&path).await?.map(|l| l.entries).unwrap_or_default();
            let mut all: Vec<_> =
                files.iter().map(|e| format!("{} {} {}\n", e.name, e.size, e.modified)).collect();
            all.push(entry.modified.clone());
            all.sort();
            let mark = twox_hash::XxHash64::oneshot(0, all.concat().as_bytes());
            let newest = files.into_iter().map(|e| e.modified).max().unwrap_or_default();
            saves.push(Save {
                title: line(&sfo, "TITLE").unwrap_or_else(|| entry.name.clone()),
                detail: line(&sfo, "SUB_TITLE").or_else(|| line(&sfo, "DETAIL")),
                user: user.clone(),
                name: entry.name,
                modified: entry.modified.max(newest),
                mark: format!("{mark:016x}"),
                path,
            });
        }
    }
    saves.sort_by_cached_key(|s| (s.title.to_lowercase(), s.name.clone()));
    Ok((users, saves))
}

/// The picture of a game or save: `folder` is one of the paths above.
pub async fn picture(
    ftp: &mut Ftp,
    folder: &str,
    large: bool,
) -> Result<Option<Vec<u8>>, FtpError> {
    let file = if large { "PIC1.PNG" } else { "ICON0.PNG" };
    let picture =
        small(ftp, &paths::join(folder, file), if large { 16 << 20 } else { PICTURE }).await?;
    Ok(picture.filter(|p| p.starts_with(b"\x89PNG\r\n\x1a\n")))
}

pub fn has_picture(folder: &str) -> bool {
    let parts: Vec<&str> = folder.split('/').skip(1).collect();
    match parts.as_slice() {
        ["dev_hdd0", "game", _] => true,
        ["dev_hdd0", "home", user, "savedata", _] => is_user(user),
        _ => false,
    }
}

/// The name of the save that this folder here holds a backup of.
pub fn backup_name(folder: &Path) -> Result<String, String> {
    let wrong = "This folder is not a backup of a save";
    if folder.to_string_lossy().ends_with(UNFINISHED) {
        return Err("This backup is not complete".into());
    }
    let sfo = std::fs::read(folder.join("PARAM.SFO")).map_err(|_| wrong.to_string())?;
    if sfo_text(&sfo, "CATEGORY").as_deref() != Some("SD") {
        return Err(wrong.into());
    }
    // A second copy here is "NAME (2)"; the save knows its own name.
    let name = sfo_text(&sfo, "SAVEDATA_DIRECTORY")
        .or_else(|| Some(folder.file_name()?.to_str()?.to_string()))
        .filter(|n| {
            n.len() <= 31 && n.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        });
    name.ok_or_else(|| wrong.into())
}

/// What a backup is of: the game, and what the save says about itself.
pub fn backup_words(folder: &Path) -> (Option<String>, Option<String>) {
    let sfo = std::fs::read(folder.join("PARAM.SFO")).unwrap_or_default();
    let text = |key| sfo_text(&sfo, key).filter(|t| !t.trim().is_empty());
    (text("TITLE"), text("SUB_TITLE"))
}

/// The place of a save, when the PS3 has that user.
pub async fn place(ftp: &mut Ftp, user: &str, name: &str) -> Result<Option<String>, FtpError> {
    let folder = saves_of(user);
    let there = is_user(user) && ftp.is_dir(&folder).await?;
    Ok(there.then(|| paths::join(&folder, name)))
}

/// Where the save that is there now goes; it is moved, not deleted. Makes the folder for it.
pub async fn aside(ftp: &mut Ftp, user: &str, name: &str, now: u64) -> Result<String, FtpError> {
    let mut part = String::new();
    for name in ASIDE[1..].split('/') {
        part = format!("{part}/{name}");
        if part != "/dev_hdd0" {
            ftp.make_dir(&part).await?;
        }
    }
    Ok(format!("{ASIDE}/{user}-{now}-{name}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_photos_from_their_folder() {
        assert_eq!(photo_kind("/dev_hdd0/photo/2026/a.JPG"), Some("image/jpeg"));
        for no in [
            "/dev_hdd0/photo",
            "/dev_hdd0/photos/a.jpg",
            "/dev_hdd0/photo/a.txt",
            "/dev_flash/a.png",
            "/dev_hdd0/photo.png",
        ] {
            assert_eq!(photo_kind(no), None, "{no}");
        }
        assert!(is_video("a.MP4") && !is_video("mp4") && !is_video("a.jpg"));
    }

    #[test]
    fn only_pictures_of_games_and_saves() {
        for ok in ["/dev_hdd0/game/NPUB30000", "/dev_hdd0/home/00000001/savedata/BLUS30000-SAVE"] {
            assert!(has_picture(ok), "{ok}");
        }
        for no in ["/dev_hdd0/game", "/dev_hdd0/home/1/savedata/A", "/dev_flash/vsh/x", "/", ""] {
            assert!(!has_picture(no), "{no}");
        }
    }
}
