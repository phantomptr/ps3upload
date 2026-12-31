//! Somebody's own plugins: the one that was started last on each PS3, and those that were used before.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::jobs::now_ms;
use crate::store;

/// So many are offered again.
const KEPT: usize = 8;

/// The PS3 does not say whether it still runs: a restart ends it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Started {
    pub name: String,
    pub path: PathBuf,
    /// When, in milliseconds since 1970.
    pub at: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Used {
    pub name: String,
    pub path: PathBuf,
}

#[derive(Default, Serialize, Deserialize)]
struct Known {
    /// By the console's ID.
    last: HashMap<String, Started>,
    /// The newest first.
    used: Vec<PathBuf>,
}

pub struct Plugins {
    path: PathBuf,
    known: Mutex<Known>,
}

fn name(path: &Path) -> String {
    path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned()
}

impl Plugins {
    pub fn open(state: &Path) -> Arc<Self> {
        let path = state.join("plugins.json");
        let known = Mutex::new(store::load(&path).unwrap_or_default());
        Arc::new(Self { path, known })
    }

    pub fn last(&self, console: &str) -> Option<Started> {
        self.known.lock().unwrap().last.get(console).cloned()
    }

    /// Those that are still there. A drive that is not plugged in may come back: nothing is forgotten for that.
    pub fn used(&self) -> Vec<Used> {
        let paths = self.known.lock().unwrap().used.clone();
        paths
            .into_iter()
            .filter(|p| p.is_file())
            .map(|p| Used { name: name(&p), path: p })
            .collect()
    }

    pub fn started(&self, console: &str, path: &Path) {
        let mut known = self.known.lock().unwrap();
        let now = Started { name: name(path), path: path.into(), at: now_ms() };
        known.last.insert(console.into(), now);
        known.used.retain(|p| p != path);
        known.used.insert(0, path.into());
        known.used.truncate(KEPT);
        self.keep(&known);
    }

    pub fn stopped(&self, console: &str) {
        let mut known = self.known.lock().unwrap();
        if known.last.remove(console).is_some() {
            self.keep(&known);
        }
    }

    /// Only a help for the page: what was asked for is done, also when this cannot be written.
    fn keep(&self, known: &Known) {
        let _ = store::save(&self.path, known, false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_what_was_used() {
        let dir = tempfile::tempdir().unwrap();
        let file = |n: usize| dir.path().join(format!("{n}.sprx"));
        let all = Plugins::open(dir.path());
        for n in 0..10 {
            std::fs::write(file(n), "x").unwrap();
            all.started("a", &file(n));
        }
        all.started("b", &file(5));
        std::fs::remove_file(file(9)).unwrap();
        let again = Plugins::open(dir.path());
        let names: Vec<_> = again.used().into_iter().map(|u| u.name).collect();
        assert_eq!(names, ["5", "8", "7", "6", "4", "3", "2"].map(|n| format!("{n}.sprx")));
        assert_eq!(again.last("a").unwrap().name, "9.sprx");
        again.stopped("a");
        let after = Plugins::open(dir.path());
        assert_eq!((after.last("a"), after.last("b").unwrap().path), (None, file(5)));
    }
}
