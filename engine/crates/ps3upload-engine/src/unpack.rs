//! Unpacks a .zip or .7z on this computer, one at a time, into a folder of the engine's own. What comes out is sent like
//! anything else, and the folder goes away when no transfer needs it any more.

use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::builds::State;
use crate::{log, walk};

const LARGEST_COUNT: usize = 200_000;
const STOPPED: &str = "Stopped";

#[derive(Debug, Clone, Serialize)]
pub struct View {
    pub state: State,
    pub name: String,
    pub bytes_done: u64,
    pub bytes_total: u64,
    /// Once it is done: the folder with what is worth looking at. Folders around everything are skipped.
    pub folder: Option<PathBuf>,
    pub error: Option<String>,
}

struct Work {
    name: String,
    folder: PathBuf,
    done: AtomicU64,
    total: AtomicU64,
    stop: AtomicBool,
    end: Mutex<Option<Result<PathBuf, String>>>,
}

pub struct Unpacks {
    root: PathBuf,
    now: Mutex<Option<Arc<Work>>>,
    held: Arc<Mutex<Vec<PathBuf>>>,
}

/// While this is there, a folder of an archive stays, also without a transfer.
pub struct Held {
    folder: PathBuf,
    all: Arc<Mutex<Vec<PathBuf>>>,
}

impl Drop for Held {
    fn drop(&mut self) {
        let mut all = self.all.lock().unwrap();
        if let Some(at) = all.iter().position(|f| *f == self.folder) {
            all.swap_remove(at);
        }
    }
}

pub fn is_archive(path: &Path) -> bool {
    let ending = path.extension().and_then(|e| e.to_str()).unwrap_or_default();
    ["zip", "7z"].iter().any(|e| ending.eq_ignore_ascii_case(e))
}

impl Unpacks {
    pub fn open(root: PathBuf) -> Self {
        Self { root, now: Mutex::default(), held: Arc::default() }
    }

    /// `None`: this path did not come out of an archive.
    pub fn hold(&self, path: &Path) -> Option<Held> {
        let first = path.strip_prefix(&self.root).ok()?.components().next()?;
        let folder = self.root.join(first);
        self.held.lock().unwrap().push(folder.clone());
        Some(Held { folder, all: self.held.clone() })
    }

    fn is_held(&self, folder: &Path) -> bool {
        self.held.lock().unwrap().iter().any(|f| f == folder)
    }

    pub fn view(&self) -> Option<View> {
        let now = self.now.lock().unwrap();
        let work = now.as_ref()?;
        let (state, folder, error) = match &*work.end.lock().unwrap() {
            None => (State::Running, None, None),
            Some(Ok(folder)) => (State::Done, Some(folder.clone()), None),
            Some(Err(why)) if why == STOPPED => (State::Stopped, None, None),
            Some(Err(why)) => (State::Failed, None, Some(why.clone())),
        };
        Some(View {
            state,
            name: work.name.clone(),
            bytes_done: work.done.load(Ordering::Relaxed),
            bytes_total: work.total.load(Ordering::Relaxed),
            folder,
            error,
        })
    }

    pub fn start(&self, archive: &Path) -> Result<View, String> {
        if !archive.is_absolute() || !archive.is_file() || !is_archive(archive) {
            return Err("PS3Upload unpacks .zip and .7z files".into());
        }
        let mut now = self.now.lock().unwrap();
        if now.as_ref().is_some_and(|w| w.end.lock().unwrap().is_none()) {
            return Err("Something is being unpacked already. Wait for it, or stop it".into());
        }
        std::fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        let folder = tempfile::Builder::new()
            .prefix("un-")
            .tempdir_in(&self.root)
            .map_err(|e| e.to_string())?
            .keep();
        let work = Arc::new(Work {
            name: archive.file_name().unwrap_or_default().to_string_lossy().into_owned(),
            folder: folder.clone(),
            done: AtomicU64::new(0),
            total: AtomicU64::new(0),
            stop: AtomicBool::new(false),
            end: Mutex::new(None),
        });
        *now = Some(work.clone());
        drop(now);
        let archive = archive.to_path_buf();
        std::thread::spawn(move || {
            let result = unpack(&archive, &folder, &work).map(|()| heart(&folder));
            if let Err(why) = &result {
                let _ = std::fs::remove_dir_all(&folder);
                log::note(&format!("Unpacking ended: {why}"));
            }
            *work.end.lock().unwrap() = Some(result);
        });
        Ok(self.view().expect("it was just put there"))
    }

    /// Stops it, or forgets the one that ended. `keep` is asked whether a transfer needs what is in the folder.
    pub fn end(&self, keep: impl Fn(&Path) -> bool) {
        let mut now = self.now.lock().unwrap();
        if let Some(work) = &*now {
            work.stop.store(true, Ordering::Relaxed);
            if work.end.lock().unwrap().is_some() {
                if !keep(&work.folder) && !self.is_held(&work.folder) {
                    let _ = std::fs::remove_dir_all(&work.folder);
                }
                *now = None;
            }
        }
    }

    /// Removes the folders no transfer needs. The one that is looked at now stays.
    pub fn tidy(&self, needed: &[String]) {
        // Held to the end, or one that starts now would not be known here.
        let now = self.now.lock().unwrap();
        let current = now.as_ref().map(|w| w.folder.clone());
        for entry in std::fs::read_dir(&self.root).into_iter().flatten().flatten() {
            let path = entry.path();
            let wanted = needed.iter().any(|n| Path::new(n).starts_with(&path));
            if !wanted && current.as_ref() != Some(&path) && !self.is_held(&path) {
                let _ = std::fs::remove_dir_all(path);
            }
        }
    }
}

/// Goes into folders that are alone, but not into a game's.
fn heart(folder: &Path) -> PathBuf {
    let mut at = folder.to_path_buf();
    loop {
        let entries: Vec<_> = std::fs::read_dir(&at).into_iter().flatten().flatten().collect();
        let [only] = entries.as_slice() else { return at };
        let name = only.file_name().to_string_lossy().to_uppercase();
        if !only.path().is_dir() || name == "PS3_GAME" {
            return at;
        }
        at = only.path();
    }
}

/// Where an entry goes. Nothing may leave the folder.
fn place(folder: &Path, name: &str) -> Result<Option<PathBuf>, String> {
    let name = name.replace('\\', "/");
    let mut to = folder.to_path_buf();
    for part in Path::new(&name).components() {
        match part {
            Component::Normal(part) => {
                let part = part.to_str().ok_or("A name in it cannot be read")?;
                if ps3upload_core::disc::is_clutter(part) || part == "__MACOSX" {
                    return Ok(None);
                }
                if part.contains(|c: char| c.is_control() || "<>:\"|?*".contains(c)) {
                    return Err(format!("A name in it cannot be used here: {part}"));
                }
                to.push(part);
            }
            Component::CurDir => {}
            _ => return Err(format!("A name in it leads out of its folder: {name}")),
        }
    }
    Ok((to != folder).then_some(to))
}

impl Work {
    fn plan(&self, count: usize, bytes: u64) -> Result<(), String> {
        if count > LARGEST_COUNT {
            return Err("There are too many files in it".into());
        }
        if fs4::available_space(&self.folder).is_ok_and(|free| free < bytes) {
            return Err(format!(
                "Not enough space on this computer to unpack it: {} needed",
                crate::transfer::size_text(bytes)
            ));
        }
        self.total.store(bytes, Ordering::Relaxed);
        Ok(())
    }

    /// Writes one file, and no more than was announced: a small archive can hold endless zeros.
    fn write(&self, to: &Path, size: u64, from: &mut dyn Read) -> io::Result<()> {
        if let Some(dir) = to.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut file = std::fs::File::create_new(to)?;
        let (mut block, mut have) = (vec![0u8; 1 << 20], 0u64);
        loop {
            if self.stop.load(Ordering::Relaxed) {
                return Err(io::Error::other(STOPPED));
            }
            let n = from.read(&mut block)?;
            if n == 0 {
                break;
            }
            have += n as u64;
            if have > size {
                return Err(io::Error::other("a file in it is larger than it says"));
            }
            file.write_all(&block[..n])?;
            self.done.fetch_add(n as u64, Ordering::Relaxed);
        }
        if have != size {
            return Err(io::Error::other("a file in it ends too early"));
        }
        Ok(())
    }
}

fn unpack(archive: &Path, folder: &Path, work: &Work) -> Result<(), String> {
    let seven = archive.extension().is_some_and(|e| e.eq_ignore_ascii_case("7z"));
    let result = if seven { un7z(archive, folder, work) } else { unzip(archive, folder, work) };
    if work.stop.load(Ordering::Relaxed) {
        return Err(STOPPED.into());
    }
    result?;
    if walk::local(folder).is_ok_and(|p| p.files.is_empty()) {
        return Err("There is nothing in it".into());
    }
    Ok(())
}

fn damaged(e: impl std::fmt::Display) -> String {
    format!("This file cannot be unpacked: {e}")
}

fn unzip(archive: &Path, folder: &Path, work: &Work) -> Result<(), String> {
    let file = std::fs::File::open(archive).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(io::BufReader::new(file)).map_err(damaged)?;
    let mut total = 0u64;
    for i in 0..zip.len() {
        let entry = zip.by_index_raw(i).map_err(damaged)?;
        if entry.encrypted() {
            return Err("It has a password. Unpack it with another program first".into());
        }
        total = total.saturating_add(entry.size());
    }
    work.plan(zip.len(), total)?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(damaged)?;
        if entry.is_symlink() {
            continue;
        }
        let name = entry.name().map_err(damaged)?.into_owned();
        let Some(to) = place(folder, &name)? else { continue };
        if entry.is_dir() {
            std::fs::create_dir_all(&to).map_err(damaged)?;
        } else {
            let size = entry.size();
            work.write(&to, size, &mut entry).map_err(damaged)?;
        }
    }
    Ok(())
}

fn un7z(archive: &Path, folder: &Path, work: &Work) -> Result<(), String> {
    let mut seven = sevenz_rust2::ArchiveReader::open(archive, sevenz_rust2::Password::empty())
        .map_err(|e| {
            let text = e.to_string();
            if text.to_lowercase().contains("password") || text.to_lowercase().contains("aes") {
                "It has a password. Unpack it with another program first".into()
            } else {
                damaged(text)
            }
        })?;
    let files = &seven.archive().files;
    let total = files.iter().fold(0u64, |sum, f| sum.saturating_add(f.size()));
    work.plan(files.len(), total)?;
    let mut why = None;
    let result = seven.for_each_entries(|entry, from| {
        let mut one = || -> Result<(), String> {
            let Some(to) = place(folder, entry.name())? else {
                // The next file comes after this one in the same stream.
                io::copy(from, &mut io::sink()).map_err(damaged)?;
                return Ok(());
            };
            if entry.is_directory() {
                return std::fs::create_dir_all(&to).map_err(damaged);
            }
            work.write(&to, entry.size(), from).map_err(damaged)
        };
        match one() {
            Ok(()) => Ok(true),
            Err(e) => {
                why = Some(e);
                Ok(false)
            }
        }
    });
    match why {
        Some(why) => Err(why),
        None => result.map_err(damaged),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn zip_of(path: &Path, files: &[(&str, &[u8])]) {
        let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        for (name, body) in files {
            let how = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            zip.start_file(*name, how).unwrap();
            zip.write_all(body).unwrap();
        }
        zip.finish().unwrap();
    }

    fn wait(all: &Unpacks) -> View {
        loop {
            let view = all.view().unwrap();
            if view.state != State::Running {
                return view;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn unpacks_and_tidies_up() {
        let dir = tempfile::tempdir().unwrap();
        let all = Unpacks::open(dir.path().join("unpacked"));
        let file = dir.path().join("a game.ZIP");
        let big = vec![5u8; 3 << 20];
        zip_of(
            &file,
            &[
                ("outer/inner/a b.pkg", &big),
                ("outer/inner/readme.txt", b"x"),
                ("__MACOSX/outer/._a", b"x"),
                ("outer/inner/.DS_Store", b"x"),
            ],
        );
        all.start(&file).unwrap();
        let view = wait(&all);
        assert_eq!((view.state, view.error), (State::Done, None));
        let folder = view.folder.unwrap();
        assert!(folder.ends_with("outer/inner"));
        assert_eq!(std::fs::read(folder.join("a b.pkg")).unwrap(), big);
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 2);
        // A transfer needs it; then none does.
        all.tidy(&[]);
        assert!(folder.is_dir(), "it is still looked at");
        let source = folder.join("a b.pkg").to_string_lossy().into_owned();
        all.end(|f| Path::new(&source).starts_with(f));
        assert!(all.view().is_none() && folder.is_dir());
        all.tidy(std::slice::from_ref(&source));
        assert!(folder.is_dir());
        let held = all.hold(&folder.join("a b.pkg")).unwrap();
        all.tidy(&[]);
        assert!(folder.is_dir(), "a package is being made of it");
        drop(held);
        assert!(all.hold(dir.path()).is_none());
        all.tidy(&[]);
        assert!(!folder.exists());
    }

    #[test]
    fn a_game_folder_stays_whole() {
        let dir = tempfile::tempdir().unwrap();
        let all = Unpacks::open(dir.path().join("unpacked"));
        let file = dir.path().join("a.zip");
        zip_of(&file, &[("X/PS3_GAME/PARAM.SFO", b"x")]);
        all.start(&file).unwrap();
        assert!(wait(&all).folder.unwrap().ends_with("X"));
    }

    #[test]
    fn unpacks_7z() {
        // Made with bsdtar: "d/one.pkg" is 600 times "7", "d/two" is "2".
        let dir = tempfile::tempdir().unwrap();
        let all = Unpacks::open(dir.path().join("unpacked"));
        all.start(&Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/two-files.7z")).unwrap();
        let view = wait(&all);
        let folder = view.folder.unwrap_or_else(|| panic!("{:?}", view.error));
        assert_eq!(std::fs::read(folder.join("one.pkg")).unwrap(), [b'7'; 600]);
        assert_eq!(std::fs::read(folder.join("two")).unwrap(), b"2");
    }

    #[test]
    fn refuses_what_is_odd() {
        let dir = tempfile::tempdir().unwrap();
        let all = Unpacks::open(dir.path().join("unpacked"));
        for (name, files, why) in [
            ("out.zip", &[("../../evil", &b"x"[..])][..], "leads out"),
            ("root.zip", &[("/evil", b"x")], "leads out"),
            ("back.zip", &[("..\\evil", b"x")], "leads out"),
            ("none.zip", &[(".DS_Store", b"x")], "nothing in it"),
        ] {
            let file = dir.path().join(name);
            zip_of(&file, files);
            all.start(&file).unwrap();
            let view = wait(&all);
            assert_eq!(view.state, State::Failed, "{name}");
            assert!(view.error.unwrap().contains(why), "{name}");
        }
        assert_eq!(std::fs::read_dir(dir.path().join("unpacked")).unwrap().count(), 0);
        for name in ["rubbish.zip", "rubbish.7z"] {
            let file = dir.path().join(name);
            std::fs::write(&file, b"not an archive at all").unwrap();
            all.start(&file).unwrap();
            assert_eq!(wait(&all).state, State::Failed);
        }
        assert!(all.start(&dir.path().join("x.rar")).is_err());
        assert!(!dir.path().join("evil").exists());
    }
}
