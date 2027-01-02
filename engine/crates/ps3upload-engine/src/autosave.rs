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
    /// Per save on the PS3: its mark, and the name its backup got.
    #[serde(default)]
    pub known: HashMap<String, (String, String)>,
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
            Some(folder) if plans.get(console).is_some_and(|p| p.folder == folder) => None,
            Some(folder) => plans.insert(console.into(), Plan { folder, ..Plan::default() }),
            None => plans.remove(console),
        };
        store::save(&self.path, &*plans, true)
    }

    /// Also when that state was not copied to its end: it goes on under the same name.
    fn remember(&self, console: &str, save: &Save, name: &str) {
        let mut plans = self.plans.lock().unwrap();
        let now = (save.mark.clone(), name.to_string());
        if let Some(plan) = plans.get_mut(console).filter(|p| p.known.get(&save.path) != Some(&now))
        {
            plan.known.insert(save.path.clone(), now);
            let _ = store::save(&self.path, &*plans, false);
        }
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
        let result = back_up(self, console, queue, &plan).await;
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

/// What was kept of one save.
#[derive(Debug, PartialEq, Serialize)]
pub struct Kept {
    pub name: String,
    pub user: String,
    pub title: String,
    pub detail: Option<String>,
    /// The newest first.
    pub states: Vec<State>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct State {
    /// The save's folder on this computer, for putting it back.
    pub path: PathBuf,
    /// `20261226114500`: when it was saved, or copied when the PS3's clock was wrong.
    pub at: String,
}

/// The backups of a PS3's saves that are complete.
pub fn kept(folder: &Path, console: &Console) -> Vec<Kept> {
    let of_this = folder.join(plain(&format!("{} {}", console.name.trim(), console.id)));
    let Ok(entries) = std::fs::read_dir(of_this) else { return Vec::new() };
    let mut all: Vec<Kept> = entries
        .flatten()
        .filter_map(|entry| {
            let text = entry.file_name().into_string().ok()?;
            let (_, user) = text.rsplit_once(' ')?;
            let found = states(&entry.path()).into_iter().rev().filter_map(|state| {
                let inside = std::fs::read_dir(entry.path().join(&state)).ok()?;
                let folder = inside.flatten().map(|e| e.path()).find(|p| p.is_dir())?;
                let name = library::backup_name(&folder).ok()?;
                Some((name, State { path: folder, at: state.replace('-', "") }))
            });
            let found: Vec<_> = found.collect();
            let (name, newest) = found.first()?;
            let (title, detail) = library::backup_words(&newest.path);
            let title = title.unwrap_or_else(|| name.clone());
            let name = name.clone();
            let states = found.into_iter().map(|(_, state)| state).collect();
            Some(Kept { name, user: user.into(), title, detail, states })
        })
        .collect();
    all.sort_by_cached_key(|k| (k.title.to_lowercase(), k.name.clone(), k.user.clone()));
    all
}

/// `20261226114500` as a folder's name.
fn state(save: &Save) -> String {
    match save.modified.split_at_checked(8) {
        Some((day, time)) if !time.is_empty() => format!("{}-{}", plain(day), plain(time)),
        _ => "0".into(),
    }
}

/// The states that are there, by name.
fn states(all: &Path) -> Vec<String> {
    let is_ours = |n: &str| {
        n.len() == 15
            && n.bytes()
                .enumerate()
                .all(|(i, b)| if i == 8 { b == b'-' } else { b.is_ascii_digit() })
    };
    let Ok(entries) = std::fs::read_dir(all) else { return Vec::new() };
    let names = entries.flatten().filter_map(|e| e.file_name().into_string().ok());
    let mut names: Vec<_> = names.filter(|n| is_ours(n)).collect();
    names.sort();
    names
}

/// The name of a new state. It must come after all others, because the first ones go away: the PS3's own time is taken
/// only when it does. One whose clock was reset says 2005, and would lose what was saved today.
fn new_state(save: &Save, there: &[String], now: u64) -> String {
    let own = state(save);
    // `2026-12-24 20:15:30.123`
    let digits =
        |ms| log::time(ms).chars().filter(char::is_ascii_digit).take(14).collect::<String>();
    let name = |digits: &str| format!("{}-{}", &digits[..8], &digits[8..]);
    let last = there.last().map_or("", String::as_str);
    let day = 24 * 3600 * 1000;
    if own.len() == 15 && own.as_str() > last && own < name(&digits(now + 2 * day)) {
        return own;
    }
    let now = name(&digits(now));
    if now.as_str() > last {
        return now;
    }
    let last: u64 = last.replace('-', "").parse().unwrap_or(0);
    name(&format!("{:014}", last + 1))
}

async fn back_up(
    auto: &AutoSave,
    console: &Console,
    queue: &Queue,
    plan: &Plan,
) -> Result<usize, String> {
    let folder = plan.folder.as_path();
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
        let name = plain(&save.name);
        let state = match plan.known.get(&save.path) {
            // The same one, or it never came here: then it goes on under that name.
            Some((mark, state)) if *mark == save.mark || !all.join(state).join(&name).exists() => {
                state.clone()
            }
            // Begun by an older PS3Upload, which named all of them by the PS3's time.
            None if all.join(state(&save)).is_dir() => state(&save),
            _ => new_state(&save, &states(&all), now_ms()),
        };
        auto.remember(&console.id, &save, &state);
        let dest = all.join(state).join(&name);
        let name = dest.to_string_lossy().into_owned();
        if dest.exists() {
            continue;
        }
        // One that broke off goes on, instead of another one beside it.
        if let Some(job) = known.iter().find(|j| j.dest == name) {
            if (job.status == Status::Failed || queue.was_closed(&job.id))
                && queue.resume(&job.id).is_ok()
            {
                count += 1;
            }
            if job.status != Status::Done {
                continue;
            }
        }
        std::fs::create_dir_all(dest.parent().unwrap_or(&all)).map_err(|e| e.to_string())?;
        queue.add(Kind::Download, console.id.clone(), save.path.clone(), name, Options::default());
        forget_old(&all, &plain(&save.name), &queue.sources());
        count += 1;
    }
    Ok(count)
}

/// Keeps the newest states. Only folders that look exactly like ours go, and none that is not complete.
/// `needed`: what transfers read, as one that puts an old state back.
fn forget_old(all: &Path, name: &str, needed: &[String]) {
    let whole = |n: &String| all.join(n).join(name).join("PARAM.SFO").is_file();
    let states: Vec<String> = states(all).into_iter().filter(whole).collect();
    // The one that is being copied now comes on top.
    let too_many = (states.len() + 1).saturating_sub(KEEP);
    for old in &states[..too_many] {
        if needed.iter().any(|path| Path::new(path).starts_with(all.join(old))) {
            continue;
        }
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
        // One that is being put back stays.
        let needed = state("20261210-120000").to_string_lossy().into_owned();
        forget_old(dir.path(), "SAVE", &[needed]);
        assert!(state("20261210-120000").exists());
        forget_old(dir.path(), "SAVE", &[]);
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
    fn a_clock_that_was_reset_loses_nothing() {
        let save = |modified: &str| Save {
            path: "/dev_hdd0/home/00000001/savedata/A".into(),
            user: "00000001".into(),
            name: "A".into(),
            title: "A".into(),
            detail: None,
            modified: modified.into(),
            mark: String::new(),
        };
        let now = 1_798_329_600_000; // 2026-12-27
        let there = |all: &[&str]| all.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let name = |modified: &str, all: &[&str]| new_state(&save(modified), &there(all), now);
        assert_eq!(name("20121105101500", &[]), "20121105-101500");
        assert_eq!(name("20261226101500", &["20261226-101400"]), "20261226-101500");
        // The PS3 says 2005: it is newer than what is there all the same.
        assert_eq!(name("20050101000300", &["20261226-101500"]), "20261227-000000");
        assert_eq!(name("20050101000300", &["20261227-000000"]), "20261227-000001");
        // One from the future, and the ones after it.
        assert_eq!(name("20380101000000", &["20261226-101500"]), "20261227-000000");
        assert_eq!(name("20261226101500", &["20380101-000000"]), "20380101-000001");
        assert_eq!(name("", &["20261226-101500"]), "20261227-000000");
    }

    #[test]
    fn names_for_every_system() {
        assert_eq!(plain("Living: Room?"), "Living_ Room_");
        assert_eq!(plain(" .. "), "PS3");
    }
}
