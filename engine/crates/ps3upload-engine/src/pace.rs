//! What transfers may take of the network, and keeping this computer awake for them.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::time::Instant;

use crate::jobs::{Queue, Status};
use crate::store;

/// Bytes per second; 0: as fast as it goes.
static LIMIT: AtomicU64 = AtomicU64::new(0);
/// Less than this would take a day for a game.
pub const LEAST: u64 = 50_000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Choice {
    /// Bytes per second. Nothing: as fast as it goes.
    pub limit: Option<u64>,
    /// This computer does not sleep while something is sent or copied.
    pub awake: bool,
}

impl Default for Choice {
    fn default() -> Self {
        Self { limit: None, awake: true }
    }
}

pub fn is_limited() -> bool {
    LIMIT.load(Relaxed) > 0
}

/// Waits so long that a piece takes its time. One for each file.
#[derive(Default)]
pub struct Brake {
    next: Option<Instant>,
}

impl Brake {
    pub async fn after(&mut self, bytes: usize) {
        self.with(bytes, LIMIT.load(Relaxed)).await;
    }

    async fn with(&mut self, bytes: usize, limit: u64) {
        if limit == 0 {
            self.next = None;
            return;
        }
        let now = Instant::now();
        // What was not used a while ago is not made up for all at once.
        let from = self.next.map_or(now, |n| n.max(now - Duration::from_millis(200)));
        let next = from + Duration::from_secs_f64(bytes as f64 / limit as f64);
        self.next = Some(next);
        // Never so long that a pause has to wait for it.
        tokio::time::sleep_until(next.min(now + Duration::from_secs(5))).await;
    }
}

pub struct Pace {
    path: PathBuf,
    now: Mutex<Choice>,
}

impl Pace {
    pub fn open(state: &Path) -> Arc<Self> {
        let path = state.join("pace.json");
        let now: Choice = store::load(&path).unwrap_or_default();
        LIMIT.store(now.limit.unwrap_or(0), Relaxed);
        Arc::new(Self { path, now: Mutex::new(now) })
    }

    pub fn get(&self) -> Choice {
        self.now.lock().unwrap().clone()
    }

    pub fn set(&self, mut choice: Choice) -> std::io::Result<Choice> {
        choice.limit = choice.limit.filter(|l| *l > 0).map(|l| l.max(LEAST));
        store::save(&self.path, &choice, false)?;
        LIMIT.store(choice.limit.unwrap_or(0), Relaxed);
        *self.now.lock().unwrap() = choice.clone();
        Ok(choice)
    }

    /// Holds the computer awake as long as a transfer runs.
    pub async fn run(self: Arc<Self>, queue: Arc<Queue>) {
        let mut awake = None;
        loop {
            let busy = queue.views().iter().any(|j| j.status == Status::Running);
            match (busy && self.get().awake, &awake) {
                (true, None) => awake = Some(Awake::begin()),
                (false, Some(_)) => awake = None,
                _ => {}
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    }
}

/// As long as this is there, the computer does not fall asleep by itself. Its screen may.
struct Awake {
    #[cfg(not(windows))]
    helper: Option<std::process::Child>,
    #[cfg(windows)]
    _end: std::sync::mpsc::Sender<()>,
}

impl Awake {
    #[cfg(not(windows))]
    fn begin() -> Self {
        use std::process::{Command, Stdio};
        let mut command = if cfg!(target_os = "macos") {
            // It ends with this program, whatever happens to it.
            let mut c = Command::new("/usr/bin/caffeinate");
            c.args(["-i", "-w", &std::process::id().to_string()]);
            c
        } else {
            let mut c = Command::new("systemd-inhibit");
            let wait =
                format!("while kill -0 {} 2>/dev/null; do sleep 15; done", std::process::id());
            c.args(["--what=idle:sleep", "--who=PS3Upload", "--why=Transfers", "sh", "-c", &wait]);
            c
        };
        // A phone or a small Linux has no such thing: then it is as it was.
        let quiet = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let helper = if cfg!(any(target_os = "ios", target_os = "android")) {
            None
        } else {
            quiet.spawn().ok()
        };
        Self { helper }
    }

    #[cfg(windows)]
    fn begin() -> Self {
        #[link(name = "kernel32")]
        extern "system" {
            fn SetThreadExecutionState(flags: u32) -> u32;
        }
        const CONTINUOUS: u32 = 0x8000_0000;
        const SYSTEM_REQUIRED: u32 = 1;
        let (end, wait) = std::sync::mpsc::channel::<()>();
        // It holds for the thread that asked, so that one waits.
        std::thread::spawn(move || {
            // SAFETY: a call of Windows with a number, documented for this.
            unsafe { SetThreadExecutionState(CONTINUOUS | SYSTEM_REQUIRED) };
            let _ = wait.recv();
            unsafe { SetThreadExecutionState(CONTINUOUS) };
        });
        Self { _end: end }
    }
}

#[cfg(not(windows))]
impl Drop for Awake {
    fn drop(&mut self) {
        if let Some(mut helper) = self.helper.take() {
            let _ = helper.kill();
            let _ = helper.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn as_fast_as_it_may() {
        let begin = Instant::now();
        let mut brake = Brake::default();
        for _ in 0..100 {
            brake.with(10_000, 100_000).await;
        }
        assert_eq!(begin.elapsed().as_secs(), 10);
        // A pause gives no right to a rush.
        tokio::time::sleep(Duration::from_secs(60)).await;
        let again = Instant::now();
        for _ in 0..100 {
            brake.with(10_000, 100_000).await;
        }
        assert!(again.elapsed() >= Duration::from_millis(9700), "{:?}", again.elapsed());
        let free = Instant::now();
        brake.with(1 << 30, 0).await;
        assert_eq!(free.elapsed(), Duration::ZERO);
    }

    #[test]
    fn keeps_what_was_chosen() {
        let dir = tempfile::tempdir().unwrap();
        let pace = Pace::open(dir.path());
        assert_eq!(pace.get(), Choice { limit: None, awake: true });
        // Set without the shared limit, which other tests' transfers obey.
        std::fs::write(dir.path().join("pace.json"), r#"{"limit":null,"awake":false}"#).unwrap();
        assert!(!Pace::open(dir.path()).get().awake);
    }
}
