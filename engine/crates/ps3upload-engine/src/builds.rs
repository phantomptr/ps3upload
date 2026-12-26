//! A game folder being made into a `.pkg` on this computer: one at a time, with its progress, and it can be
//! stopped. It is not a transfer: no PS3 has a part in it.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use ps3upload_core::disc;
use ps3upload_core::pkg::{self, BuildError, BuiltPackage};
use serde::Serialize;

use crate::unpack::Held;
use crate::{log, walk};

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Running,
    Done,
    Failed,
    Stopped,
}

#[derive(Debug, Clone, Serialize)]
pub struct View {
    pub state: State,
    pub title: String,
    pub bytes_done: u64,
    pub bytes_total: u64,
    /// Once it is done.
    pub package: Option<BuiltPackage>,
    pub error: Option<String>,
}

struct Build {
    title: String,
    total: u64,
    done: AtomicU64,
    stop: AtomicBool,
    end: Mutex<Option<Result<BuiltPackage, BuildError>>>,
}

impl Build {
    fn view(&self) -> View {
        let end = self.end.lock().unwrap();
        let (state, package, error) = match &*end {
            None => (State::Running, None, None),
            Some(Ok(package)) => (State::Done, Some(package.clone()), None),
            Some(Err(BuildError::Stopped)) => (State::Stopped, None, None),
            Some(Err(e)) => (State::Failed, None, Some(e.to_string())),
        };
        View {
            state,
            title: self.title.clone(),
            bytes_done: self.done.load(Ordering::Relaxed).min(self.total),
            bytes_total: self.total,
            package,
            error,
        }
    }
}

#[derive(Default)]
pub struct Builds(Mutex<Option<Arc<Build>>>);

/// The package is a little larger than the game: its list of files, and what fills up the last block of each.
fn needed(game: &disc::GameFolder) -> u64 {
    game.bytes + (game.files + game.dirs) as u64 * 320 + (1 << 20)
}

fn check_room(dir: &Path, free: std::io::Result<u64>, need: u64) -> Result<(), String> {
    // A drive that does not tell its free space is tried: a full one ends the build and leaves nothing.
    match free {
        Ok(free) if free < need => Err(format!(
            "Not enough space in {}: {} needed, {} free",
            dir.display(),
            crate::transfer::size_text(need),
            crate::transfer::size_text(free)
        )),
        _ => Ok(()),
    }
}

impl Builds {
    pub fn view(&self) -> Option<View> {
        self.0.lock().unwrap().as_ref().map(|b| b.view())
    }

    /// Without `out_dir` the package goes beside the game's folder. Reads files: not for an async task.
    /// `held`: what keeps the source there until the package is done.
    pub fn start(
        &self,
        source: &Path,
        out_dir: Option<PathBuf>,
        held: Option<Held>,
    ) -> Result<View, String> {
        let game = disc::inspect(source).map_err(|e| e.to_string())?;
        if !game.eboot_home_ready {
            return Err(BuildError::NeedsHomeExecutable.to_string());
        }
        let dir = out_dir.unwrap_or_else(|| game.root.parent().unwrap_or(&game.root).to_path_buf());
        if !dir.is_dir() {
            return Err("The folder for the package does not exist".into());
        }
        check_room(&dir, fs4::available_space(&dir), needed(&game))?;
        let mut now = self.0.lock().unwrap();
        if now.as_ref().is_some_and(|b| b.view().state == State::Running) {
            return Err("Another game is being made into a package. Wait for it, or stop it".into());
        }
        let out = walk::free_name(&dir, &format!("{}.pkg", game.title_id), &[]);
        let build = Arc::new(Build {
            title: game.title.clone(),
            total: game.bytes * 2, // every file is read twice
            done: AtomicU64::new(0),
            stop: AtomicBool::new(false),
            end: Mutex::new(None),
        });
        *now = Some(build.clone());
        drop(now);
        let view = build.view();
        std::thread::spawn(move || {
            log::note(&format!("Makes {} of {}", out.display(), game.game_dir.display()));
            let mut on = |bytes| {
                build.done.fetch_add(bytes, Ordering::Relaxed);
                !build.stop.load(Ordering::Relaxed)
            };
            let end = pkg::build_folder(&game, &out, &mut on);
            log::note(&match &end {
                Ok(p) => format!("The package is done: {} bytes", p.bytes),
                Err(e) => format!("The package was not made: {e}"),
            });
            drop(held);
            *build.end.lock().unwrap() = Some(end);
        });
        Ok(view)
    }

    pub fn stop(&self) {
        let mut now = self.0.lock().unwrap();
        if let Some(build) = &*now {
            if build.view().state == State::Running {
                build.stop.store(true, Ordering::Relaxed);
            } else {
                *now = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_when_there_is_no_room() {
        let dir = tempfile::tempdir().unwrap();
        let free = || fs4::available_space(dir.path());
        assert!(check_room(dir.path(), free(), 1).is_ok());
        let why = check_room(dir.path(), free(), u64::MAX).unwrap_err();
        assert!(why.contains("Not enough space"), "{why}");
        let unknown = Err(std::io::ErrorKind::Unsupported.into());
        assert!(check_room(dir.path(), unknown, u64::MAX).is_ok());
    }
}
