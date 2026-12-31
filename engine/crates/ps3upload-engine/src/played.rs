//! What was played on each PS3 and for how long, as far as PS3Upload was there to see it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ps3upload_core::webman::parse_helper_info;
use serde::{Deserialize, Serialize};

use crate::alerts::Alerts;
use crate::games::{self, Running};
use crate::jobs::now_ms;
use crate::store::{self, Consoles};
use crate::transfer::connect;

/// Two looks that are further apart than this say nothing about the time between them.
const GAP: u64 = 4 * 60_000;
const EVERY: Duration = Duration::from_secs(60);
/// A PS3 that is off is not asked every minute.
const REST: u32 = 5;
const KEPT: usize = 300;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Played {
    pub id: String,
    pub title: Option<String>,
    /// Seen last, in milliseconds since 1970.
    pub last: u64,
    pub seconds: u64,
    pub times: u32,
}

#[derive(Default)]
struct Now {
    /// The game of the last look, and when that was.
    game: Option<(String, u64)>,
}

pub struct Book {
    path: PathBuf,
    all: Mutex<HashMap<String, Vec<Played>>>,
    now: Mutex<HashMap<String, Now>>,
    looked: Mutex<HashMap<String, u64>>,
}

impl Book {
    pub fn open(state: &Path) -> Arc<Self> {
        let path = state.join("played.json");
        let all = Mutex::new(store::load(&path).unwrap_or_default());
        Arc::new(Self { path, all, now: Mutex::default(), looked: Mutex::default() })
    }

    /// The last played first.
    pub fn of(&self, console: &str) -> Vec<Played> {
        self.all.lock().unwrap().get(console).cloned().unwrap_or_default()
    }

    pub fn forget(&self, console: &str) -> std::io::Result<()> {
        let mut all = self.all.lock().unwrap();
        all.remove(console);
        store::save(&self.path, &*all, false)
    }

    /// What a look at the PS3 said. Everybody who looks tells it.
    pub fn seen(&self, console: &str, running: &Running, at: u64) {
        self.looked.lock().unwrap().insert(console.into(), at);
        let mut now = self.now.lock().unwrap();
        let before = now.entry(console.into()).or_default();
        let id = match (running.state, &running.id) {
            ("game", Some(id)) => id.clone(),
            // Its name comes some seconds after it started.
            ("game", None) => return,
            _ => return before.game = None,
        };
        let same = before.game.as_ref().filter(|(was, _)| *was == id);
        let more = same.map(|(_, t)| at.saturating_sub(*t)).filter(|ms| *ms <= GAP);
        // Between two parts of a second nothing gets lost.
        let begun = at - more.map_or(0, |ms| ms % 1000);
        let is_new = same.is_none();
        before.game = Some((id.clone(), begun));
        drop(now);

        let mut all = self.all.lock().unwrap();
        let list = all.entry(console.into()).or_default();
        let place = list.iter().position(|p| p.id == id);
        let mut one = place.map(|i| list.remove(i)).unwrap_or(Played {
            id,
            title: None,
            last: at,
            seconds: 0,
            times: 0,
        });
        one.title = running.title.clone().or(one.title);
        one.last = at;
        one.seconds += more.unwrap_or(0) / 1000;
        one.times += u32::from(is_new);
        list.insert(0, one);
        list.truncate(KEPT);
        let _ = store::save(&self.path, &*all, false);
    }

    /// Looks once a minute, when nobody else did.
    pub async fn run(self: Arc<Self>, consoles: Arc<Consoles>, alerts: Arc<Alerts>) {
        let mut rest: HashMap<String, u32> = HashMap::new();
        loop {
            tokio::time::sleep(EVERY).await;
            for console in consoles.all() {
                let left = rest.entry(console.id.clone()).or_default();
                let looked = self.looked.lock().unwrap().get(&console.id).copied().unwrap_or(0);
                let lately = now_ms().saturating_sub(looked) < EVERY.as_millis() as u64 * 9 / 10;
                if lately || consoles.is_left_alone(&console.id) || games::Busy::is(&console.id) {
                    continue;
                }
                if *left > 0 {
                    *left -= 1;
                    continue;
                }
                let found = async {
                    let mut ftp = connect(&console).await.ok()?;
                    let running = match ftp.can_play() {
                        true => games::running(&mut ftp).await.ok(),
                        false => None,
                    };
                    if let Ok(info) = ftp.ask("XINFO").await {
                        let warm = parse_helper_info(&info).warmest();
                        alerts.heat(&console.id, &console.name, warm);
                    }
                    ftp.quit().await;
                    running
                };
                match found.await {
                    Some(running) => self.seen(&console.id, &running, now_ms()),
                    None => *left = REST,
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(id: &str) -> Running {
        Running { state: "game", id: Some(id.into()), title: Some(format!("Game {id}")) }
    }

    #[test]
    fn counts_what_it_saw() {
        let dir = tempfile::tempdir().unwrap();
        let book = Book::open(dir.path());
        let menu = Running { state: "menu", ..Default::default() };
        let mut at = 1_000_000;
        for _ in 0..=100 {
            book.seen("a", &game("X"), at);
            at += 6_500;
        }
        book.seen("a", &menu, at);
        book.seen("a", &game("Y"), at + 1000);
        // An hour without a look: nobody knows what was.
        book.seen("a", &game("Y"), at + 3_600_000);
        let nameless = Running { id: None, title: None, ..game("") };
        book.seen("a", &nameless, at + 3_601_000);
        book.seen("a", &game("Y"), at + 3_660_000);
        let list = Book::open(dir.path()).of("a");
        let short: Vec<_> = list.iter().map(|p| (p.id.as_str(), p.seconds, p.times)).collect();
        assert_eq!(short, [("Y", 60, 1), ("X", 650, 1)]);
        assert_eq!(list[1].title.as_deref(), Some("Game X"));
        assert!(book.of("b").is_empty());
        book.forget("a").unwrap();
        assert!(Book::open(dir.path()).of("a").is_empty());
    }
}
