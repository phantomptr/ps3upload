//! The engine's own files: the saved consoles, and one file per transfer.

use std::collections::HashMap;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

pub fn default_dir() -> PathBuf {
    std::env::var_os("PS3UPLOAD_STATE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::data_dir().unwrap_or_else(|| PathBuf::from(".")).join("PS3Upload"))
}

/// Writes the whole file or leaves the old one. New files are readable by their owner only (the
/// console list can hold an FTP password): `NamedTempFile` makes them so.
///
/// `sync` waits until it is on the disk, so that it survives a power cut too. Transfers save after
/// every file and do without.
pub fn save<T: Serialize>(path: &Path, value: &T, sync: bool) -> io::Result<()> {
    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(&serde_json::to_vec(value)?)?;
    if sync {
        file.as_file().sync_all()?;
    }
    file.persist(path).map_err(|e| e.error)?;
    Ok(())
}

/// `None` when there is no such file. One that cannot be read is set aside, never overwritten.
pub fn load<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let raw = std::fs::read(path).ok()?;
    match serde_json::from_slice(&raw) {
        Ok(value) => Some(value),
        Err(e) => {
            eprintln!("{} cannot be read ({e}); kept as .damaged", path.display());
            let _ = std::fs::rename(path, path.with_extension("json.damaged"));
            None
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Console {
    pub id: String,
    pub name: String,
    pub host: String,
    #[serde(default = "ftp_port")]
    pub ftp_port: u16,
    #[serde(default = "http_port")]
    pub http_port: u16,
    #[serde(default)]
    pub password: Option<String>,
    /// Our own helper, and the loader that starts it. 0: do not use them.
    #[serde(default = "helper_port")]
    pub helper_port: u16,
    #[serde(default = "loader_port")]
    pub loader_port: u16,
}

pub fn helper_port() -> u16 {
    ps3upload_core::discover::HELPER_PORT
}

pub fn loader_port() -> u16 {
    ps3upload_core::loader::PORT
}

pub fn ftp_port() -> u16 {
    21
}

pub fn http_port() -> u16 {
    80
}

#[derive(Serialize, Deserialize)]
struct ConsolesFile {
    /// For later changes of this file.
    version: u32,
    consoles: Vec<Console>,
}

pub struct Consoles {
    path: PathBuf,
    list: Mutex<Vec<Console>>,
    quiet: Mutex<HashMap<String, Instant>>,
}

/// Held while an engine works with a state folder: two must not run the same transfers.
pub struct StateLock(#[allow(dead_code)] std::fs::File);

pub fn lock(dir: &Path) -> io::Result<StateLock> {
    std::fs::create_dir_all(dir)?;
    let file = std::fs::File::create(dir.join("lock"))?;
    match file.try_lock() {
        Ok(()) => Ok(StateLock(file)),
        Err(std::fs::TryLockError::WouldBlock) => {
            Err(io::Error::other("PS3Upload is running already (another copy uses its files)"))
        }
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

impl Consoles {
    pub fn open(dir: &Path) -> Self {
        let path = dir.join("consoles.json");
        let list = load::<ConsolesFile>(&path).map(|f| f.consoles).unwrap_or_default();
        Self { list: Mutex::new(list), path, quiet: Mutex::default() }
    }

    /// Leaves a console alone for a while: it was told to restart or turn off, still answers for
    /// some seconds, and must not be given work then.
    pub fn leave_alone(&self, id: &str, time: Duration) {
        self.quiet.lock().unwrap().insert(id.into(), Instant::now() + time);
    }

    pub fn is_left_alone(&self, id: &str) -> bool {
        self.quiet.lock().unwrap().get(id).is_some_and(|until| Instant::now() < *until)
    }

    pub fn all(&self) -> Vec<Console> {
        self.list.lock().unwrap().clone()
    }

    pub fn get(&self, id: &str) -> Option<Console> {
        self.list.lock().unwrap().iter().find(|c| c.id == id).cloned()
    }

    /// Changes the list and saves it; when saving fails nothing is changed.
    pub fn change<R>(&self, f: impl FnOnce(&mut Vec<Console>) -> R) -> io::Result<R> {
        let mut list = self.list.lock().unwrap();
        let mut next = list.clone();
        let result = f(&mut next);
        save(&self.path, &ConsolesFile { version: 1, consoles: next.clone() }, true)?;
        *list = next;
        Ok(result)
    }
}
