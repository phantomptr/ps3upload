//! What happens at a time of day while PS3Upload is open: go on with paused transfers, back up saves, turn the PS3 off.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::autosave::AutoSave;
use crate::jobs::{now_ms, Queue, Status};
use crate::log;
use crate::off::{self, Off};
use crate::store::{self, Consoles};

const DAY: i64 = 24 * 60;
/// A computer that slept over the time does it when it wakes within this, in minutes, and not hours later.
const LATE: i64 = 15;
const MOST: usize = 20;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum What {
    /// Paused and failed transfers go on.
    Send,
    Backup,
    /// Only from the menu, never out of a game.
    Off,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Task {
    #[serde(default)]
    pub id: String,
    pub console: String,
    pub what: What,
    /// Minutes since midnight where the person is.
    pub at: u16,
    /// Monday is 0. None: every day.
    #[serde(default)]
    pub days: Vec<u8>,
    /// The day it was done last, counted from 1970.
    #[serde(default)]
    pub done: i64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    tasks: Vec<Task>,
    /// Minutes the person's time is ahead of UTC, as their page said last.
    zone: i64,
}

pub struct Clocked {
    path: PathBuf,
    kept: Mutex<Kept>,
}

/// The day since 1970 and the minute of it, there.
fn there(ms: u64, zone: i64) -> (i64, i64) {
    let minutes = (ms / 60_000) as i64 + zone;
    (minutes.div_euclid(DAY), minutes.rem_euclid(DAY))
}

impl Task {
    fn is_due(&self, day: i64, minute: i64) -> bool {
        // 1970 began on a Thursday.
        let weekday = (day + 3).rem_euclid(7) as u8;
        let today = self.days.is_empty() || self.days.contains(&weekday);
        let since = minute - i64::from(self.at);
        today && self.done != day && (0..LATE).contains(&since)
    }
}

impl Clocked {
    pub fn open(state: &Path) -> Arc<Self> {
        let path = state.join("clocked.json");
        let kept = Mutex::new(store::load(&path).unwrap_or_default());
        Arc::new(Self { path, kept })
    }

    pub fn of(&self, console: &str) -> Vec<Task> {
        let kept = self.kept.lock().unwrap();
        kept.tasks.iter().filter(|t| t.console == console).cloned().collect()
    }

    fn save(&self, kept: &Kept) -> Result<(), String> {
        store::save(&self.path, kept, true).map_err(|e| e.to_string())
    }

    pub fn add(&self, mut task: Task, zone: i64) -> Result<(), String> {
        if i64::from(task.at) >= DAY || task.days.iter().any(|d| *d > 6) || zone.abs() > DAY {
            return Err("This is not a time".into());
        }
        let mut kept = self.kept.lock().unwrap();
        if kept.tasks.len() >= MOST {
            return Err("There are too many already".into());
        }
        kept.zone = zone;
        let (day, minute) = there(now_ms(), zone);
        task.id = format!("{:x}", now_ms());
        // One for a time that has just been begins tomorrow.
        task.done = if minute >= i64::from(task.at) { day } else { 0 };
        kept.tasks.push(task);
        self.save(&kept)
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        let mut kept = self.kept.lock().unwrap();
        kept.tasks.retain(|t| t.id != id);
        self.save(&kept)
    }

    /// Summer time begins, or the computer travels.
    pub fn set_zone(&self, zone: i64) {
        let mut kept = self.kept.lock().unwrap();
        if zone.abs() <= DAY && kept.zone != zone && !kept.tasks.is_empty() {
            kept.zone = zone;
            let _ = self.save(&kept);
        }
    }

    /// The ones for now. Each is given once a day.
    fn take(&self, ms: u64) -> Vec<Task> {
        let mut kept = self.kept.lock().unwrap();
        let (day, minute) = there(ms, kept.zone);
        let mut due = Vec::new();
        for task in &mut kept.tasks {
            if task.is_due(day, minute) {
                task.done = day;
                due.push(task.clone());
            }
        }
        if !due.is_empty() {
            let _ = self.save(&kept);
        }
        due
    }

    pub async fn run(
        self: Arc<Self>,
        consoles: Arc<Consoles>,
        queue: Arc<Queue>,
        autosave: Arc<AutoSave>,
        off: Arc<Off>,
    ) {
        loop {
            tokio::time::sleep(Duration::from_secs(20)).await;
            for task in self.take(now_ms()) {
                let Some(console) = consoles.get(&task.console) else { continue };
                log::note(&format!("It is time: {:?}", task.what));
                match task.what {
                    What::Send => {
                        let stopped = |s| matches!(s, Status::Paused | Status::Failed);
                        for job in queue.views() {
                            if job.console == task.console && stopped(job.status) {
                                let _ = queue.resume(&job.id);
                            }
                        }
                    }
                    What::Backup => {
                        let _ = autosave.look(&console, &queue).await;
                    }
                    What::Off if off::busy(&queue, &task.console) => {
                        // Not in the middle of a transfer: after the last one.
                        let _ = off.want(&task.console, true, &queue);
                        log::note("Transfers run: the PS3 is turned off after them");
                    }
                    What::Off => {
                        match off::turn_off(&console, || !off::busy(&queue, &task.console)).await {
                            Ok(true) => {
                                consoles.leave_alone(&task.console, Duration::from_secs(45))
                            }
                            _ => {
                                log::note("The PS3 stays on: it is off already, or something runs")
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(at: u16, days: &[u8]) -> Task {
        let days = days.to_vec();
        Task { id: "x".into(), console: "a".into(), what: What::Off, at, days, done: 0 }
    }

    #[test]
    fn at_the_time_there_and_once_a_day() {
        let dir = tempfile::tempdir().unwrap();
        let clocked = Clocked::open(dir.path());
        {
            let mut kept = clocked.kept.lock().unwrap();
            kept.zone = -300;
            kept.tasks = vec![task(60, &[]), task(60, &[3])];
        }
        // 2026-12-31, a Thursday, 01:00 in New York.
        let one = 1_798_696_800_000;
        let minute = 60_000;
        assert!(clocked.take(one - minute).is_empty());
        assert_eq!(clocked.take(one + 2 * minute).len(), 2);
        assert!(clocked.take(one + 3 * minute).is_empty());
        let day = 1440 * minute;
        assert_eq!(clocked.take(one + day).len(), 1); // Friday
        assert!(clocked.take(one + 2 * day + 20 * minute).is_empty(), "too late");
        assert_eq!(Clocked::open(dir.path()).of("a").len(), 2);
    }

    #[test]
    fn takes_only_times() {
        let dir = tempfile::tempdir().unwrap();
        let clocked = Clocked::open(dir.path());
        assert!(clocked.add(task(1440, &[]), 0).is_err());
        assert!(clocked.add(task(5, &[7]), 0).is_err());
        clocked.add(task(5, &[0, 6]), 60).unwrap();
        let id = clocked.of("a")[0].id.clone();
        clocked.remove(&id).unwrap();
        assert!(clocked.of("a").is_empty() && clocked.of("b").is_empty());
    }
}
