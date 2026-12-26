//! What an upload or download is made of: the files, their sizes, the folders.

use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use ps3upload_core::ftp::{Ftp, FtpError};
use ps3upload_core::paths;
use serde::{Deserialize, Serialize};

use crate::install::PackagePlan;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlanFile {
    /// Path below the source, with `/`. Empty when the source is one file.
    pub rel: String,
    pub size: u64,
    /// Uploads: milliseconds since 1970. Downloads: the PS3's own clock, `YYYYMMDDHHMMSS`.
    #[serde(default)]
    pub modified: u64,
    /// It is inside a package, this far into its data.
    #[serde(default)]
    pub inside: Option<u64>,
    /// A file of that name on the PS3 stays.
    #[serde(default)]
    pub keep: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Plan {
    pub files: Vec<PlanFile>,
    /// Folders below the source, parents first.
    pub dirs: Vec<String>,
    /// Links, which are not followed.
    pub links: usize,
    #[serde(default)]
    pub package: Option<PackagePlan>,
}

pub fn modified_ms(meta: &std::fs::Metadata) -> u64 {
    let since = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
    since.map_or(0, |d| d.as_millis() as u64)
}

pub fn local(source: &Path) -> io::Result<Plan> {
    let meta = std::fs::metadata(source)?;
    let mut plan = Plan::default();
    if meta.is_file() {
        let modified = modified_ms(&meta);
        plan.files.push(PlanFile { size: meta.len(), modified, ..PlanFile::default() });
        return Ok(plan);
    }
    if !meta.is_dir() {
        return Err(io::Error::other("This is neither a file nor a folder"));
    }
    let mut todo = vec![(source.to_path_buf(), String::new())];
    while let Some((dir, prefix)) = todo.pop() {
        let mut entries: Vec<_> = std::fs::read_dir(&dir)?.collect::<Result<_, _>>()?;
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for entry in entries {
            let name = entry.file_name().into_string().map_err(|name| {
                io::Error::other(format!("This name cannot be read: {}", name.to_string_lossy()))
            })?;
            if ps3upload_core::disc::is_clutter(&name) {
                continue;
            }
            let rel = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
            let meta = entry.metadata()?; // does not follow links
            if meta.is_dir() {
                plan.dirs.push(rel.clone());
                todo.push((entry.path(), rel));
            } else if meta.is_file() {
                let modified = modified_ms(&meta);
                plan.files.push(PlanFile {
                    rel,
                    size: meta.len(),
                    modified,
                    ..PlanFile::default()
                });
            } else {
                plan.links += 1;
            }
        }
    }
    plan.files.sort_by(|a, b| a.rel.cmp(&b.rel));
    plan.dirs.sort();
    Ok(plan)
}

/// How much these files and folders are, for a person who is about to send them. `None`: it takes too long to tell.
pub fn weigh(paths: &[PathBuf], until: std::time::Instant) -> io::Result<Option<(u64, u64)>> {
    let (mut bytes, mut files) = (0, 0);
    let mut dirs = Vec::new();
    for path in paths {
        let meta = std::fs::metadata(path)?;
        if meta.is_dir() {
            dirs.push(path.clone());
        } else {
            (bytes, files) = (bytes + meta.len(), files + 1);
        }
    }
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(&dir)? {
            if std::time::Instant::now() > until {
                return Ok(None);
            }
            let entry = entry?;
            if entry.file_name().to_str().is_some_and(ps3upload_core::disc::is_clutter) {
                continue;
            }
            let meta = entry.metadata()?; // does not follow links
            if meta.is_dir() {
                dirs.push(entry.path());
            } else if meta.is_file() {
                (bytes, files) = (bytes + meta.len(), files + 1);
            }
        }
    }
    Ok(Some((bytes, files)))
}

/// A name from the PS3 that is safe to use as a file name here.
fn safe_name(name: &str) -> bool {
    let odd = |c: char| c.is_control() || matches!(c, '/' | '\\');
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(odd)
        && !(cfg!(windows)
            && (name.contains(['<', '>', ':', '"', '|', '?', '*']) || name.ends_with(['.', ' '])))
}

/// How deep a folder on the PS3 may go: a drive with a broken folder table can loop.
const MAX_DEPTH: usize = 32;

pub async fn remote(ftp: &mut Ftp, source: &str) -> Result<Plan, WalkError> {
    let mut plan = Plan::default();
    let mut todo = vec![(source.to_string(), String::new(), 0)];
    let mut first = true;
    while let Some((dir, prefix, depth)) = todo.pop() {
        let Some(list) = ftp.list(&dir).await? else {
            if first {
                let size = ftp.size(source).await?;
                let size = size.ok_or_else(|| WalkError::Missing(source.into()))?;
                let modified = modified_there(ftp, source).await?;
                plan.files.push(PlanFile { size, modified, ..PlanFile::default() });
                return Ok(plan);
            }
            return Err(WalkError::Missing(dir));
        };
        first = false;
        if !list.whole() {
            return Err(WalkError::Unread(dir));
        }
        for entry in list.entries {
            if !safe_name(&entry.name) {
                return Err(WalkError::Name(paths::join(&dir, &entry.name)));
            }
            let rel =
                if prefix.is_empty() { entry.name } else { format!("{prefix}/{}", entry.name) };
            if !entry.dir {
                let modified = entry.modified.parse().unwrap_or(0);
                plan.files.push(PlanFile {
                    rel,
                    size: entry.size,
                    modified,
                    ..PlanFile::default()
                });
            } else if depth < MAX_DEPTH {
                plan.dirs.push(rel.clone());
                todo.push((paths::join(source, &rel), rel, depth + 1));
            } else {
                return Err(WalkError::Deep(dir));
            }
        }
    }
    plan.files.sort_by(|a, b| a.rel.cmp(&b.rel));
    plan.dirs.sort();
    Ok(plan)
}

/// As large as others make them: a whole number of what the PS3 reads at once, under 4 GB.
const PART: u64 = 0xFFFF_0000;

/// One file as parts: `name.0`, `name.1`...
pub fn in_parts(plan: &Plan, name: &str) -> Plan {
    parts_of(plan, name, PART)
}

fn parts_of(plan: &Plan, name: &str, most: u64) -> Plan {
    let Some(file) = plan.files.first() else { return plan.clone() };
    let part = |n: u64| PlanFile {
        rel: format!("{name}.{n}"),
        size: most.min(file.size - n * most),
        modified: file.modified,
        inside: Some(n * most),
        keep: false,
    };
    Plan { files: (0..file.size.div_ceil(most).max(1)).map(part).collect(), ..Plan::default() }
}

/// When a file on the PS3 was changed, by the PS3's clock; 0 when its folder does not say.
pub async fn modified_there(ftp: &mut Ftp, file: &str) -> Result<u64, FtpError> {
    let list = ftp.list(paths::parent(file)).await?;
    let entry = list.and_then(|l| l.entries.into_iter().find(|e| e.name == paths::name(file)));
    Ok(entry.and_then(|e| e.modified.parse().ok()).unwrap_or(0))
}

#[derive(Debug, thiserror::Error)]
pub enum WalkError {
    #[error(transparent)]
    Ftp(#[from] FtpError),
    #[error("This is not on the PS3: {0}")]
    Missing(String),
    #[error("The PS3 could not read all of this folder: {0}. Is the drive all right?")]
    Unread(String),
    #[error("There are too many folders inside each other: {0}")]
    Deep(String),
    #[error("This name cannot be used on this computer: {0}")]
    Name(String),
}

/// The name of a file or folder from the PS3 while it is not complete.
pub const UNFINISHED: &str = ".ps3part";

pub fn unfinished(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(UNFINISHED);
    name.into()
}

/// `dir/name`, or `dir/name (2)` and so on when that is taken: by something there, or by a transfer that
/// has not made it yet (`promised`).
pub fn free_name(dir: &Path, name: &str, promised: &[String]) -> PathBuf {
    let same = |p: &Path, q: &String| p.to_string_lossy().to_lowercase() == q.to_lowercase();
    let free = |p: &PathBuf| {
        !p.exists() && !unfinished(p).exists() && !promised.iter().any(|q| same(p, q))
    };
    let first = dir.join(name);
    if free(&first) {
        return first;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s, format!(".{e}")),
        _ => (name, String::new()),
    };
    (2..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(free).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_in_parts() {
        let one = |size| Plan {
            files: vec![PlanFile { size, modified: 7, ..PlanFile::default() }],
            ..Plan::default()
        };
        let parts: Vec<_> = parts_of(&one(25), "a.iso", 10)
            .files
            .into_iter()
            .map(|f| (f.rel, f.size, f.inside))
            .collect();
        assert_eq!(
            parts,
            [
                ("a.iso.0".into(), 10, Some(0)),
                ("a.iso.1".into(), 10, Some(10)),
                ("a.iso.2".into(), 5, Some(20))
            ]
        );
        assert_eq!(parts_of(&one(20), "a.iso", 10).files.len(), 2);
        assert_eq!(in_parts(&one(20), "a.iso").files.len(), 1);
    }

    #[test]
    fn plans_a_folder() {
        let dir = tempfile::tempdir().unwrap();
        for d in ["b/c", "empty"] {
            std::fs::create_dir_all(dir.path().join(d)).unwrap();
        }
        for f in ["a.txt", "b/c/d.txt", ".DS_Store", "b/._x"] {
            std::fs::write(dir.path().join(f), "12345").unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink("/", dir.path().join("link")).unwrap();
        let plan = local(dir.path()).unwrap();
        let files: Vec<_> = plan.files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(files, ["a.txt", "b/c/d.txt"]);
        assert_eq!(plan.dirs, ["b", "b/c", "empty"]);
        assert_eq!(plan.links, usize::from(cfg!(unix)));
    }

    #[test]
    fn finds_a_free_name() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.pkg"), "").unwrap();
        std::fs::create_dir(dir.path().join("c.ps3part")).unwrap();
        let promised = [dir.path().join("A (2).pkg").to_string_lossy().into_owned()];
        assert_eq!(free_name(dir.path(), "a.pkg", &[]), dir.path().join("a (2).pkg"));
        assert_eq!(free_name(dir.path(), "a.pkg", &promised), dir.path().join("a (3).pkg"));
        assert_eq!(free_name(dir.path(), "b.pkg", &promised), dir.path().join("b.pkg"));
        assert_eq!(free_name(dir.path(), "c", &[]), dir.path().join("c (2)"));
    }
}
