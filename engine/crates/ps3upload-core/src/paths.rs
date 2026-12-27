//! Paths on the PS3: what may be read, and what this app agrees to change.
//!
//! webMAN runs with full rights and its folder delete is recursive, so one wrong path could wipe
//! a drive or the system software. Every change goes through [`check_change`] or [`check_remove`].

use thiserror::Error;

/// webMAN keeps paths in 263-byte buffers and drops what does not fit. Stay clear of that, with
/// room for the suffix an unfinished upload carries.
pub const MAX_PATH_BYTES: usize = 240;

/// The largest file FAT32 (every USB drive the PS3 reads by itself) can hold.
pub const FAT32_MAX_FILE: u64 = u32::MAX as u64;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum PathError {
    #[error("This is not a full path on the PS3: {0}")]
    NotAbsolute(String),
    #[error("This path has characters the PS3 cannot use: {0}")]
    BadCharacters(String),
    #[error("This path is too long for the PS3 ({0} bytes, the limit is {MAX_PATH_BYTES})")]
    TooLong(usize),
    #[error("PS3Upload does not change this place, because the PS3 needs it to start: {0}")]
    System(String),
    #[error("PS3Upload does not remove or rename this folder, because the PS3 needs it: {0}")]
    Protected(String),
}

/// Checks a path and writes it the plain way: no doubled or trailing slashes, no `.` or `..`.
pub fn clean(path: &str) -> Result<String, PathError> {
    if !path.starts_with('/') {
        return Err(PathError::NotAbsolute(path.into()));
    }
    // A line break would end the FTP command and start another one.
    if path.chars().any(char::is_control) || path.contains('\\') || has_webman_tag(path) {
        return Err(PathError::BadCharacters(path.escape_debug().to_string()));
    }
    let mut out = String::with_capacity(path.len());
    for part in path.split('/').filter(|p| !p.is_empty()) {
        if part == "." || part == ".." {
            return Err(PathError::BadCharacters(path.into()));
        }
        out.push('/');
        out.push_str(part);
    }
    if out.is_empty() {
        out.push('/');
    }
    if out.len() > MAX_PATH_BYTES {
        return Err(PathError::TooLong(out.len()));
    }
    // webMAN silently leaves these out of names on USB drives, so the file would get another name.
    if is_fat(&out) && out.contains(['"', '<', '|', '>', ':', '*', '?']) {
        return Err(PathError::BadCharacters(out));
    }
    Ok(out)
}

/// webMAN replaces `$USERID$`, `$RND$` and the like inside any path it is given.
fn has_webman_tag(path: &str) -> bool {
    let mut parts = path.split('$');
    parts.next();
    let inner: Vec<&str> = parts.collect();
    inner.len() >= 2
        && inner[..inner.len() - 1].iter().any(|p| {
            !p.is_empty() && p.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        })
}

pub fn is_usb(path: &str) -> bool {
    path.starts_with("/dev_usb")
}

/// USB drives and memory cards are FAT32: no file over 4 GB, and "a" and "A" are one name.
pub fn is_fat(path: &str) -> bool {
    is_usb(path) || ["/dev_sd", "/dev_ms", "/dev_cf"].contains(&volume(path))
}

/// The drive a path is on: `/dev_hdd0/game/X` is on `/dev_hdd0`.
pub fn volume(path: &str) -> &str {
    match path.strip_prefix('/').and_then(|rest| rest.find('/')) {
        Some(at) => &path[..at + 1],
        None => path,
    }
}

pub fn join(dir: &str, name: &str) -> String {
    if dir == "/" {
        format!("/{name}")
    } else {
        format!("{dir}/{name}")
    }
}

pub fn parent(path: &str) -> &str {
    match path.rfind('/') {
        Some(0) | None => "/",
        Some(at) => &path[..at],
    }
}

pub fn name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Drives a person stores things on. Everything else (`/dev_flash*`, `/dev_blind`, the disc) is
/// the system software or cannot be written.
fn is_storage(volume: &str) -> bool {
    ["/dev_hdd0", "/dev_hdd1", "/dev_cf", "/dev_sd", "/dev_ms"].contains(&volume)
        || is_usb(volume)
        || volume.starts_with("/dev_ntfs")
}

/// Internal-drive folders with the PS3's own databases and licences: nothing in them is touched.
const SYSTEM_TREES: [&str; 5] = ["vsh", "mms", "drm", "data", "vm"];
/// Internal-drive folders the PS3 expects to find. Things inside them may be changed.
const KEPT_FOLDERS: [&str; 9] =
    ["game", "home", "tmp", "theme", "photo", "music", "video", "savedata", "crash"];

/// May something be created or written at `path`? Returns the cleaned path.
pub fn check_change(path: &str) -> Result<String, PathError> {
    let path = clean(path)?;
    let mut parts = path[1..].split('/');
    let vol = volume(&path);
    if !is_storage(vol) {
        return Err(PathError::System(path));
    }
    // Cobra runs what it names inside the kernel at every start: a wrong file there, and the PS3
    // does not start.
    if name(&path) == "boot_plugins_kernel.txt" {
        return Err(PathError::System(path));
    }
    parts.next();
    if vol == "/dev_hdd0" {
        if let Some(first) = parts.next() {
            if SYSTEM_TREES.contains(&first) {
                return Err(PathError::System(path));
            }
        }
    }
    Ok(path)
}

/// Like [`check_change`], for what PS3Upload itself writes: also the PS3's list of packages that wait
/// to be installed.
pub fn check_ours(path: &str) -> Result<String, PathError> {
    let path = clean(path)?;
    match path.strip_prefix(crate::pkg::TASKS) {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => Ok(path),
        _ => check_change(&path),
    }
}

/// May `path` itself be removed, renamed or moved? Returns the cleaned path.
pub fn check_remove(path: &str) -> Result<String, PathError> {
    let path = check_change(path)?;
    let parts: Vec<&str> = path[1..].split('/').collect();
    let protected = match parts.as_slice() {
        // A whole drive.
        [_] => true,
        ["dev_hdd0", first] => KEPT_FOLDERS.contains(first),
        // A PS3 user and the folders their account lives in.
        ["dev_hdd0", "home", _] => true,
        ["dev_hdd0", "home", _, "exdata" | "savedata" | "trophy" | "localusername"] => true,
        _ => false,
    };
    if protected {
        return Err(PathError::Protected(path));
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_and_refuses() {
        assert!(is_fat("/dev_sd/x") && is_fat("/dev_ms") && is_fat("/dev_usb006/x"));
        assert!(!is_fat("/dev_hdd0/dev_sd") && !is_fat("/dev_sdx/a"));
        assert_eq!(clean("/dev_hdd0//game/").unwrap(), "/dev_hdd0/game");
        assert_eq!(clean("/").unwrap(), "/");
        assert!(clean("dev_hdd0").is_err());
        assert!(clean("/dev_hdd0/../dev_flash").is_err());
        assert!(clean("/dev_hdd0/a\r\nDELE /b").is_err());
        assert!(clean("/dev_hdd0/home/$USERID$/x").is_err());
        assert!(clean("/dev_hdd0/costs $5 or $6").is_ok());
        assert!(clean(&format!("/dev_hdd0/{}", "a".repeat(250))).is_err());
        assert!(clean("/dev_usb000/a:b").is_err());
        assert!(clean("/dev_hdd0/a:b").is_ok());
    }

    #[test]
    fn only_storage_can_change() {
        for bad in [
            "/",
            "/x",
            "/dev_flash/vsh",
            "/dev_blind/a",
            "/dev_bdvd/a",
            "/dev_hdd0/mms/db",
            "/dev_hdd0/boot_plugins_kernel.txt",
        ] {
            assert!(check_change(bad).is_err(), "{bad}");
        }
        for ok in ["/dev_hdd0/packages/a.pkg", "/dev_usb000/x", "/dev_hdd0/boot_plugins.txt"] {
            assert!(check_change(ok).is_ok(), "{ok}");
        }
    }

    #[test]
    fn our_own_places() {
        assert!(check_ours("/dev_hdd0/vsh/game_pkg/80000002/d0.pdb").is_ok());
        for bad in ["/dev_hdd0/vsh/game_pkgs/x", "/dev_hdd0/vsh/etc", "/dev_hdd0/vsh/game_pkg/../x"]
        {
            assert!(check_ours(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn keeps_what_the_ps3_needs() {
        for bad in [
            "/dev_hdd0",
            "/dev_hdd0/",
            "/dev_usb000",
            "/dev_hdd0/game",
            "/dev_hdd0/home/00000001",
            "/dev_hdd0/home/00000001/savedata",
        ] {
            assert!(check_remove(bad).is_err(), "{bad}");
        }
        for ok in ["/dev_hdd0/game/TEST00001", "/dev_hdd0/home/00000001/savedata/SAVE1"] {
            assert!(check_remove(ok).is_ok(), "{ok}");
        }
    }

    #[test]
    fn parts() {
        assert_eq!(volume("/dev_hdd0/game/X"), "/dev_hdd0");
        assert_eq!(volume("/dev_hdd0"), "/dev_hdd0");
        assert_eq!(parent("/dev_hdd0"), "/");
        assert_eq!(parent("/dev_hdd0/a/b"), "/dev_hdd0/a");
        assert_eq!(name("/dev_hdd0/a/b"), "b");
        assert_eq!(join("/", "dev_hdd0"), "/dev_hdd0");
    }
}
