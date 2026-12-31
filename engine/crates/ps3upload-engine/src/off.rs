//! Turning a PS3 off once everything was sent, because somebody asked for that. It counts for this one time.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::games;
use crate::jobs::{Queue, Status};
use crate::log;
use crate::play;
use crate::store::{Console, Consoles};
use crate::transfer::connect;

/// Tries, ten seconds apart, after which a PS3 that does not answer counts as off.
const GONE: u32 = 6;
/// So long nothing must run or wait: another one may just be on its way, and somebody may change their mind.
const QUIET: Duration = Duration::from_secs(60);
/// A PS3 that somebody plays on, or that cannot be reached, is not waited for all night.
const GIVE_UP: Duration = Duration::from_secs(3 * 3600);

#[derive(Default)]
pub struct Off {
    /// Since when nothing runs or waits any more.
    wanted: Mutex<HashMap<String, Option<Instant>>>,
}

pub fn busy(queue: &Queue, console: &str) -> bool {
    let open = |s| matches!(s, Status::Running | Status::Queued);
    queue.views().iter().any(|j| j.console == console && open(j.status))
}

/// A paused one is not finished: somebody goes on with it. One that failed is over.
fn unfinished(queue: &Queue, console: &str) -> bool {
    busy(queue, console)
        || queue.views().iter().any(|j| j.console == console && j.status == Status::Paused)
}

impl Off {
    pub fn is_wanted(&self, console: &str) -> bool {
        self.wanted.lock().unwrap().contains_key(console)
    }

    pub fn want(&self, console: &str, on: bool, queue: &Queue) -> Result<(), String> {
        if on && !busy(queue, console) {
            return Err("Nothing is being sent to this PS3 now".into());
        }
        let mut wanted = self.wanted.lock().unwrap();
        if on {
            wanted.insert(console.into(), None);
        } else {
            wanted.remove(console);
        }
        Ok(())
    }

    pub fn forget(&self, console: &str) {
        self.wanted.lock().unwrap().remove(console);
    }

    /// The ones whose time has come.
    fn due(&self, now: Instant, busy: impl Fn(&str) -> bool) -> Vec<String> {
        let mut wanted = self.wanted.lock().unwrap();
        for (console, since) in wanted.iter_mut() {
            *since = if busy(console) { None } else { since.or(Some(now)) };
        }
        wanted.retain(|_, since| since.is_none_or(|s| now - s < GIVE_UP));
        let done = |s: &Option<Instant>| s.is_some_and(|s| now - s >= QUIET);
        wanted.iter().filter(|(_, s)| done(s)).map(|(c, _)| c.clone()).collect()
    }

    pub async fn run(self: Arc<Self>, consoles: Arc<Consoles>, queue: Arc<Queue>) {
        let mut silent: HashMap<String, u32> = HashMap::new();
        loop {
            tokio::time::sleep(Duration::from_secs(10)).await;
            for id in self.due(Instant::now(), |c| unfinished(&queue, c)) {
                let Some(console) = consoles.get(&id) else { continue };
                let still = || self.is_wanted(&id) && !unfinished(&queue, &id);
                match turn_off(&console, still).await {
                    Ok(true) => {
                        log::note("Everything was sent: the PS3 was turned off, as it was wanted");
                        consoles.leave_alone(&id, Duration::from_secs(45));
                        self.forget(&id);
                        silent.remove(&id);
                    }
                    Ok(false) => drop(silent.remove(&id)),
                    Err(_) => {
                        // Somebody turned it off already. When it comes on again, that is for something else.
                        let tries = silent.entry(id.clone()).or_default();
                        *tries += 1;
                        if *tries >= GONE {
                            silent.remove(&id);
                            self.forget(&id);
                        }
                    }
                }
            }
        }
    }
}

/// Not under a game, nor while something starts. Whether it was done. `still`: looked at right before, as reaching the PS3 may take
/// a while.
pub async fn turn_off(
    console: &Console,
    still: impl Fn() -> bool,
) -> Result<bool, ps3upload_core::ftp::FtpError> {
    let mut ftp = connect(console).await?;
    if !ftp.can_play()
        || games::Busy::is(&console.id)
        || !still()
        || games::running(&mut ftp).await?.state != "menu"
    {
        ftp.quit().await;
        return Ok(false);
    }
    let Ok(busy) = games::Busy::begin(&console.id) else {
        ftp.quit().await;
        return Ok(false);
    };
    play::end_for_a_close(&console.id).await;
    if !still() {
        ftp.quit().await;
        return Ok(false);
    }
    ftp.ask("XPOWER off").await?;
    busy.keep(Duration::from_secs(10));
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_quiet_and_not_for_ever() {
        let off = Off::default();
        off.wanted.lock().unwrap().insert("a".into(), None);
        let now = Instant::now();
        assert!(off.due(now, |_| true).is_empty());
        assert!(off.due(now, |_| false).is_empty());
        assert!(off.due(now + QUIET / 2, |_| true).is_empty()); // another one came
        assert!(off.due(now + QUIET, |_| false).is_empty());
        assert_eq!(off.due(now + QUIET * 2, |_| false), ["a"]);
        assert!(off.due(now + QUIET + GIVE_UP, |_| false).is_empty());
        assert!(!off.is_wanted("a"));
    }
}
