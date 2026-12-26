//! Backs saves up by itself: now and then it looks whether a PS3 has saves that changed, and copies those here. Every
//! state of a save gets a folder of its own, and the newest few are kept.
//!
//! `<chosen folder>/<PS3 and its number>/<save>/<20261226-114500>/<save>`: the last one is what "Restore" takes.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ps3upload_core::ftp::FtpError;
use serde::{Deserialize, Serialize};

use crate::games::{self, Busy};
use crate::jobs::{now_ms, Kind, Options, Queue, Status};
use crate::library::{self, Save};
use crate::log;
use crate::store::{self, Console, Consoles};
use crate::transfer::connect;

const FIRST_AFTER: Duration = Duration::from_secs(90);
const EVERY: Duration = Duration::from_secs(20 * 60);
/// Older states of a save than so many go away.
const KEEP: usize = 10;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Plan {
    pub folder: PathBuf,
    /// When it looked last and the PS3 answered, in milliseconds since 1970.
    #[serde(default)]
    pub looked: Option<u64>,
    /// Why the last look did not work.
    #[serde(default)]
    pub problem: Option<String>,
}

pub struct AutoSave {
    path: PathBuf,
    plans: Mutex<HashMap<String, Plan>>,
}

impl AutoSave {
    pub fn open(state: &Path) -> Arc<Self> {
        let path = state.join("autosave.json");
        let plans = Mutex::new(store::load(&path).unwrap_or_default());
        Arc::new(Self { path, plans })
    }

    pub fn get(&self, console: &str) -> Option<Plan> {
        self.plans.lock().unwrap().get(console).cloned()
    }

    /// `None` turns it off. What was backed up stays.
    pub fn set(&self, console: &str, folder: Option<PathBuf>) -> std::io::Result<()> {
        let mut plans = self.plans.lock().unwrap();
        match folder {
            Some(folder) => plans.insert(console.into(), Plan { folder, ..Plan::default() }),
            None => plans.remove(console),
        };
        store::save(&self.path, &*plans, true)
    }

    fn note(&self, console: &str, result: &Result<usize, String>) {
        let mut plans = self.plans.lock().unwrap();
        let Some(plan) = plans.get_mut(console) else { return };
        match result {
            Ok(_) => (plan.looked, plan.problem) = (Some(now_ms()), None),
            Err(why) => plan.problem = Some(why.clone()),
        }
        let _ = store::save(&self.path, &*plans, false);
    }

    pub async fn run(self: Arc<Self>, consoles: Arc<Consoles>, queue: Arc<Queue>) {
        tokio::time::sleep(FIRST_AFTER).await;
        loop {
            for console in consoles.all() {
                if self.get(&console.id).is_some() && !consoles.is_left_alone(&console.id) {
                    let _ = self.look(&console, &queue).await;
                }
            }
            tokio::time::sleep(EVERY).await;
        }
    }

    /// Copies the saves that changed. How many there are.
    pub async fn look(&self, console: &Console, queue: &Queue) -> Result<usize, String> {
        let Some(plan) = self.get(&console.id) else { return Ok(0) };
        let result = back_up(console, queue, &plan.folder).await;
        self.note(&console.id, &result);
        if let Ok(count @ 1..) = result {
            log::note(&format!("Backs up {count} saves that changed"));
        }
        result
    }
}

/// A name that every system takes.
fn plain(name: &str) -> String {
    let odd = |c: char| c.is_control() || "<>:\"/\\|?*".contains(c);
    let name: String = name.chars().map(|c| if odd(c) { '_' } else { c }).collect();
    let name = name.trim().trim_end_matches('.').to_string();
    if name.is_empty() {
        "PS3".into()
    } else {
        name
    }
}

/// Where all states of a save are.
fn place(folder: &Path, console: &Console, save: &Save) -> PathBuf {
    // Two PS3s may have the same name, and each keeps only its own newest states.
    folder
        .join(plain(&format!("{} {}", console.name.trim(), console.id)))
        .join(plain(&format!("{} {}", save.name, save.user)))
}

/// `20261226114500` as a folder's name.
fn state(save: &Save) -> String {
    match save.modified.split_at_checked(8) {
        Some((day, time)) if !time.is_empty() => format!("{}-{}", plain(day), plain(time)),
        _ => "0".into(),
    }
}

async fn back_up(console: &Console, queue: &Queue, folder: &Path) -> Result<usize, String> {
    if !folder.is_dir() {
        return Err(format!("This folder is gone: {}", folder.display()));
    }
    if Busy::is(&console.id) {
        return Ok(0);
    }
    let say = |e: FtpError| e.to_string();
    let mut ftp = connect(console).await.map_err(say)?;
    // While a game runs it may be writing its save.
    if ftp.can_play() && games::running(&mut ftp).await.map_err(say)?.state != "menu" {
        ftp.quit().await;
        return Ok(0);
    }
    let (_, saves) = library::saves(&mut ftp).await.map_err(say)?;
    ftp.quit().await;
    let mut count = 0;
    let known = queue.views();
    for save in saves {
        let all = place(folder, console, &save);
        let dest = all.join(state(&save)).join(plain(&save.name));
        let name = dest.to_string_lossy().into_owned();
        if dest.exists() {
            continue;
        }
        // One that broke off goes on, instead of another one beside it.
        if let Some(job) = known.iter().find(|j| j.dest == name) {
            if job.status == Status::Failed && queue.resume(&job.id).is_ok() {
                count += 1;
            }
            if job.status != Status::Done {
                continue;
            }
        }
        std::fs::create_dir_all(dest.parent().unwrap_or(&all)).map_err(|e| e.to_string())?;
        queue.add(Kind::Download, console.id.clone(), save.path.clone(), name, Options::default());
        forget_old(&all, &plain(&save.name));
        count += 1;
    }
    Ok(count)
}

/// Keeps the newest states. Only folders that look exactly like ours go, and none that is not complete.
fn forget_old(all: &Path, name: &str) {
    let is_ours = |n: &str| {
        n.len() == 15
            && n.bytes()
                .enumerate()
                .all(|(i, b)| if i == 8 { b == b'-' } else { b.is_ascii_digit() })
    };
    let Ok(entries) = std::fs::read_dir(all) else { return };
    let mut states: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| is_ours(n) && all.join(n).join(name).join("PARAM.SFO").is_file())
        .collect();
    states.sort();
    // The one that is being copied now comes on top.
    let too_many = (states.len() + 1).saturating_sub(KEEP);
    for old in &states[..too_many] {
        let _ = std::fs::remove_dir_all(all.join(old).join(name));
        let _ = std::fs::remove_dir(all.join(old)); // only when nothing else is in it
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_newest_and_everything_that_is_not_ours() {
        let dir = tempfile::tempdir().unwrap();
        let state = |n: &str| dir.path().join(n).join("SAVE");
        for i in 10..24 {
            std::fs::create_dir_all(state(&format!("202612{i}-120000"))).unwrap();
            std::fs::write(state(&format!("202612{i}-120000")).join("PARAM.SFO"), "x").unwrap();
        }
        for other in ["my copy", "20261201-120000x", "20261201-1200"] {
            std::fs::create_dir_all(state(other)).unwrap();
            std::fs::write(state(other).join("PARAM.SFO"), "x").unwrap();
        }
        std::fs::create_dir_all(state("20261202-120000")).unwrap(); // not complete
        std::fs::write(dir.path().join("20261210-120000/note.txt"), "mine").unwrap();
        forget_old(dir.path(), "SAVE");
        let mut left: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(
            left.iter().filter(|n| state(n).join("PARAM.SFO").is_file() && n.len() == 15).count(),
            KEEP - 1
        );
        for kept in [
            "my copy",
            "20261201-120000x",
            "20261201-1200",
            "20261202-120000",
            "20261223-120000",
            "20261210-120000",
        ] {
            assert!(left.iter().any(|n| n == kept), "{kept}: {left:?}");
        }
        assert!(
            !state("20261210-120000").exists()
                && dir.path().join("20261210-120000/note.txt").exists()
        );
    }

    #[test]
    fn names_for_every_system() {
        assert_eq!(plain("Living: Room?"), "Living_ Room_");
        assert_eq!(plain(" .. "), "PS3");
    }
}
