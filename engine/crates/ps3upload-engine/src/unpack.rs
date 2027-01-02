//! Unpacks a .zip or .7z on this computer, or gets a file from a link, one at a time, into a folder of the engine's own.
//! What comes out is sent like anything else, and the folder goes away when no transfer needs it any more.

use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::time::timeout;

use crate::builds::State;
use crate::http::{self, Url};
use crate::{log, walk};

const LARGEST_COUNT: usize = 200_000;
const STOPPED: &str = "Stopped";
const TRIES: usize = 5;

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
    name: Mutex<String>,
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
        let name = work.name.lock().unwrap().clone();
        let (state, folder, error) = match &*work.end.lock().unwrap() {
            None => (State::Running, None, None),
            Some(Ok(folder)) => (State::Done, Some(folder.clone()), None),
            Some(Err(why)) if why == STOPPED => (State::Stopped, None, None),
            Some(Err(why)) => (State::Failed, None, Some(why.clone())),
        };
        Some(View {
            state,
            name,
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
        let name = archive.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let work = self.begin(name)?;
        // It may have come from a link, into a folder like this one's.
        let held = self.hold(archive);
        let archive = archive.to_path_buf();
        std::thread::spawn(move || {
            let result = unpack(&archive, &work.folder, &work).map(|()| heart(&work.folder));
            drop(held);
            work.finish(result);
        });
        Ok(self.view().expect("it was just put there"))
    }

    /// Gets the file at a link.
    pub fn fetch(&self, link: &str) -> Result<View, String> {
        let url = Url::parse(link)?;
        let work = self.begin(url.host.clone())?;
        tokio::spawn(async move {
            let result = fetch(&url, &work).await.map(|()| work.folder.clone());
            work.finish(result);
        });
        Ok(self.view().expect("it was just put there"))
    }

    fn begin(&self, name: String) -> Result<Arc<Work>, String> {
        let mut now = self.now.lock().unwrap();
        if now.as_ref().is_some_and(|w| w.end.lock().unwrap().is_none()) {
            return Err(
                "Something is being unpacked or fetched already. Wait for it, or stop it".into()
            );
        }
        std::fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        let folder = tempfile::Builder::new()
            .prefix("un-")
            .tempdir_in(&self.root)
            .map_err(|e| e.to_string())?
            .keep();
        let work = Arc::new(Work {
            name: Mutex::new(name),
            folder,
            done: AtomicU64::new(0),
            total: AtomicU64::new(0),
            stop: AtomicBool::new(false),
            end: Mutex::new(None),
        });
        *now = Some(work.clone());
        Ok(work)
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
    fn finish(&self, result: Result<PathBuf, String>) {
        if let Err(why) = &result {
            let _ = std::fs::remove_dir_all(&self.folder);
            log::note(&format!("Unpacking or fetching ended: {why}"));
        }
        *self.end.lock().unwrap() = Some(result);
    }

    /// `have`: so much of it is on the drive already.
    fn plan(&self, count: usize, bytes: u64, have: u64) -> Result<(), String> {
        if count > LARGEST_COUNT {
            return Err("There are too many files in it".into());
        }
        if fs4::available_space(&self.folder).is_ok_and(|free| free < bytes.saturating_sub(have)) {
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

/// Tries again where it stopped; gives up when nothing comes any more.
async fn fetch(url: &Url, work: &Work) -> Result<(), String> {
    let (mut have, mut tries) = (0u64, 0);
    let mut open: Option<(tokio::fs::File, PathBuf)> = None;
    let mut seen = Seen::default();
    loop {
        let before = have;
        let ended = fetch_on(url, work, &mut have, &mut open, &mut seen).await;
        if work.stop.load(Ordering::Relaxed) {
            return Err(STOPPED.into());
        }
        let why = match ended {
            Ok(()) => break,
            Err(Broken::ForGood(why)) => return Err(why),
            Err(Broken::MayGoOn(why)) => why,
        };
        tries = if have > before { 0 } else { tries + 1 };
        if tries >= TRIES || open.is_none() {
            return Err(why);
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    if let Some((mut file, _)) = open {
        // What fails at the very end is only told here.
        file.flush().await.map_err(|e| e.to_string())?;
        file.sync_all().await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// What the server said about the file when it came first: a part of another one must not be joined to it.
#[derive(Default)]
struct Seen {
    same: Option<String>,
    whole: Option<u64>,
}

enum Broken {
    ForGood(String),
    MayGoOn(String),
}

async fn fetch_on(
    url: &Url,
    work: &Work,
    have: &mut u64,
    open: &mut Option<(tokio::fs::File, PathBuf)>,
    seen: &mut Seen,
) -> Result<(), Broken> {
    let mut found = http::get(url, *have, seen.same.as_deref()).await.map_err(Broken::MayGoOn)?;
    let here = |e: io::Error| Broken::ForGood(format!("It cannot be kept here: {e}"));
    if found.answer.header("content-type").is_some_and(|t| t.starts_with("text/html")) {
        let why =
            "This link leads to a web page, not to a file. Copy the link of the download itself";
        return Err(Broken::ForGood(why.into()));
    }
    if found.answer.status == 206 {
        let right = found.answer.range().is_some_and(|(from, whole)| {
            from == *have && (whole.is_none() || seen.whole.is_none() || whole == seen.whole)
        });
        if !right || (seen.same.is_some() && found.answer.same() != seen.same) {
            // Another file, or another part of it. All of it again.
            found = http::get(url, 0, None).await.map_err(Broken::MayGoOn)?;
        }
    }
    if found.answer.status == 200 && *have > 0 {
        // This server only starts at the beginning.
        if let Some((file, _)) = open {
            file.set_len(0).await.map_err(here)?;
            file.seek(io::SeekFrom::Start(0)).await.map_err(here)?;
        }
        *have = 0;
    }
    work.done.store(*have, Ordering::Relaxed);
    if let Some(left) =
        found.answer.left.filter(|_| found.answer.header("content-length").is_some())
    {
        work.plan(1, *have + left, *have).map_err(Broken::ForGood)?;
        if *have == 0 {
            seen.whole = Some(left);
        }
    }
    if *have == 0 {
        seen.same = found.answer.same();
    }
    if open.is_none() {
        *work.name.lock().unwrap() = found.name.clone();
        let path = work.folder.join(&found.name);
        *open = Some((tokio::fs::File::create_new(&path).await.map_err(here)?, path));
    }
    let Some((file, _)) = open else { return Ok(()) };
    let broke = |e: io::Error| Broken::MayGoOn(format!("The download broke off: {e}"));
    loop {
        let next = timeout(http::WAIT, found.answer.next()).await;
        let next = next.map_err(|_| Broken::MayGoOn("The server went silent".into()))?;
        let Some(bytes) = next.map_err(broke)? else { return Ok(()) };
        if work.stop.load(Ordering::Relaxed) {
            return Err(Broken::ForGood(STOPPED.into()));
        }
        file.write_all(bytes).await.map_err(here)?;
        *have += bytes.len() as u64;
        work.done.store(*have, Ordering::Relaxed);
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
    work.plan(zip.len(), total, 0)?;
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
    work.plan(files.len(), total, 0)?;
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

    /// A server that breaks off, goes on where it stopped, and one that sends a page.
    #[tokio::test]
    async fn gets_a_file_from_a_link() {
        use tokio::io::AsyncReadExt;
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = server.local_addr().unwrap();
        let asked = tokio::spawn(async move {
            let mut asked = Vec::new();
            for answer in [
                "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n01234",
                "HTTP/1.1 206 Partial Content\r\nContent-Length: 5\r\nContent-Range: bytes 5-9/10\r\n\r\n56789",
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html>",
            ] {
                let (mut s, _) = server.accept().await.unwrap();
                let mut request = vec![0; 2000];
                let n = s.read(&mut request).await.unwrap();
                asked.push(String::from_utf8_lossy(&request[..n]).into_owned());
                s.write_all(answer.as_bytes()).await.unwrap();
            }
            asked
        });
        let dir = tempfile::tempdir().unwrap();
        let all = Unpacks::open(dir.path().join("unpacked"));
        let over = || async {
            while all.view().unwrap().state == State::Running {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            all.view().unwrap()
        };
        all.fetch(&format!("http://{at}/a%20game.pkg")).unwrap();
        let view = over().await;
        assert_eq!(
            (view.state, view.name.as_str()),
            (State::Done, "a game.pkg"),
            "{:?}",
            view.error
        );
        assert_eq!((view.bytes_done, view.bytes_total), (10, 10));
        assert_eq!(std::fs::read(view.folder.unwrap().join("a game.pkg")).unwrap(), b"0123456789");
        all.end(|_| false);
        all.fetch(&format!("http://{at}/page")).unwrap();
        assert!(over().await.error.unwrap().contains("web page"));
        assert_eq!(std::fs::read_dir(dir.path().join("unpacked")).unwrap().count(), 0);
        let asked = asked.await.unwrap();
        assert!(asked[1].contains("Range: bytes=5-"), "{asked:?}");
        assert!(all.fetch("file:///etc/passwd").is_err());
    }

    /// The file at the link changes between two parts: they must not become one.
    #[tokio::test]
    async fn starts_over_when_the_file_is_another_one() {
        use tokio::io::AsyncReadExt;
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = server.local_addr().unwrap();
        let asked = tokio::spawn(async move {
            let mut asked = Vec::new();
            for answer in [
                "HTTP/1.1 200 OK\r\nETag: \"a\"\r\nContent-Length: 10\r\n\r\nAAAAA",
                // This one does not know If-Range.
                "HTTP/1.1 206 OK\r\nETag: \"b\"\r\nContent-Length: 7\r\nContent-Range: bytes 5-11/12\r\n\r\nBBBBBBB",
                "HTTP/1.1 200 OK\r\nETag: \"b\"\r\nContent-Length: 12\r\n\r\nBBBBBBBBBBBB",
            ] {
                let (mut s, _) = server.accept().await.unwrap();
                let mut request = vec![0; 2000];
                let n = s.read(&mut request).await.unwrap();
                asked.push(String::from_utf8_lossy(&request[..n]).into_owned());
                s.write_all(answer.as_bytes()).await.unwrap();
            }
            asked
        });
        let dir = tempfile::tempdir().unwrap();
        let all = Unpacks::open(dir.path().join("unpacked"));
        all.fetch(&format!("http://{at}/a.pkg")).unwrap();
        while all.view().unwrap().state == State::Running {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let view = all.view().unwrap();
        assert_eq!((view.state, view.error), (State::Done, None));
        assert_eq!(std::fs::read(view.folder.unwrap().join("a.pkg")).unwrap(), [b'B'; 12]);
        let asked = asked.await.unwrap();
        assert!(asked[1].contains("If-Range: \"a\"") && !asked[2].contains("Range"), "{asked:?}");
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
