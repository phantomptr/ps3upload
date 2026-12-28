//! The PS3's fan and clock. The PS3 does the work itself (ps3/helper: `helper_fan.h`, `helper_clock.h`); here is what its
//! helper says about them, how far its clock is off, and the file that lets it work without a computer.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ps3upload_core::ftp::{Ftp, FtpError};
use serde::{Deserialize, Serialize};

use crate::jobs::now_ms;
use crate::store::{self, Console};
use crate::{helper, log};

/// 2026-12-22. A PS3 with our helper on it cannot be earlier: its clock was reset.
const NOT_BEFORE: i64 = 1_797_897_600;
/// More than this is worth setting, in seconds.
const OFF: i64 = 60;
/// Another look of ours may still have the time from before.
const NOT_AGAIN: Duration = Duration::from_secs(10 * 60);

pub const FAN_CHOICES: [&str; 8] = ["auto", "60", "65", "70", "75", "quiet", "balanced", "cool"];

/// What the helper says about the fan and starting with the PS3, word for word.
pub const SAID: [&str; 2] = [
    "PS3Upload looks after the fan, so it has to start with the PS3. Let the PS3 decide about its fan first",
    "PS3Upload cannot start with this PS3, and without that nobody would look after the fan after a restart",
];

/// `XINFO`'s line, by name.
pub struct Info<'a>(HashMap<&'a str, &'a str>);

impl<'a> Info<'a> {
    pub fn read(line: &'a str) -> Self {
        Self(line.split_whitespace().filter_map(|f| f.split_once('=')).collect())
    }

    fn number(&self, name: &str) -> Option<i64> {
        self.0.get(name)?.parse().ok()
    }

    fn is(&self, name: &str) -> bool {
        self.number(name).is_some_and(|n| n != 0)
    }

    /// The PS3's time zone and summer time together, in minutes.
    fn ahead(&self) -> Option<i64> {
        Some(self.number("zone")? + self.number("summer")?)
    }

    /// Whether the helper has something to do while no computer is there.
    pub fn works_alone(&self) -> bool {
        self.is("itself") || self.0.get("choice").is_some_and(|c| *c != "auto")
    }
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Fan {
    /// One of [`FAN_CHOICES`].
    choice: String,
    /// Who has it now: `ps3`, `ours` (the PS3's firmware keeps it below `keep`), or `other`.
    holder: &'static str,
    /// In degrees.
    keep: Option<i64>,
    /// It did not stay as chosen: another program wants it too, or this PS3 cannot do it.
    trouble: bool,
}

/// `None`: this PS3 does not say who has its fan, so it cannot be changed either.
pub fn fan(info: &Info) -> Option<Fan> {
    let choice = info.0.get("choice")?.to_string();
    let keep = info.number("keep").filter(|k| *k > 0);
    let holder = match info.number("policy").filter(|p| *p > 0)? {
        1 => "ps3",
        _ if keep.is_some() => "ours",
        _ => "other",
    };
    Some(Fan { choice, holder, keep, trouble: info.is("trouble") })
}

/// What there is to say about the PS3's clock.
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum State {
    Right,
    /// It shows the right time with another time zone than the one here: the time inside is wrong.
    Zone,
    /// The time inside is right, and it shows that of another time zone.
    Elsewhere,
    Off,
    /// It was reset, as after a power cut with an empty battery.
    Lost,
    /// One of the two time zones is not known.
    Unknown,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Clock {
    state: State,
    /// How far what it shows is off; for `zone`, how far its time zone is.
    minutes: i64,
    /// How many seconds what the PS3 shows is ahead of the time here. `None`: one of the two time zones is not known.
    shown: Option<i64>,
    /// The same without any time zones.
    world: i64,
    /// How many minutes the PS3's time zone and summer time are ahead of the ones here.
    zone: Option<i64>,
    /// The helper sets a lost clock by itself.
    itself: bool,
    /// It did so since the PS3 was turned on.
    mended: bool,
    /// PS3Upload sets it when it is more than a minute off.
    keep: bool,
    /// Something the helper did by itself may have frozen the PS3: it does nothing by itself any more.
    ended: bool,
}

fn clock(info: &Info, now: i64, here: Option<i32>, keep: bool) -> Option<Clock> {
    let time = info.number("time").filter(|t| *t > 0)?;
    let world = time - now;
    let zone = here.and_then(|here| Some(info.ahead()? - i64::from(here)));
    let shown = zone.map(|z| world + z * 60);
    let minutes = (shown.unwrap_or(world).abs() + 30) / 60;
    let near = |seconds: i64| seconds.abs() <= OFF;
    let (state, minutes) = match (shown, zone) {
        _ if time < NOT_BEFORE => (State::Lost, minutes),
        (Some(shown), Some(0)) if near(shown) => (State::Right, minutes),
        (Some(shown), Some(zone)) if near(shown) => (State::Zone, zone.abs()),
        (Some(_), _) if near(world) => (State::Elsewhere, minutes),
        (Some(_), _) => (State::Off, minutes),
        _ => (State::Unknown, minutes),
    };
    Some(Clock {
        state,
        minutes,
        shown,
        world,
        zone,
        itself: info.is("itself"),
        mended: info.is("mended"),
        keep,
        ended: info.is("ended"),
    })
}

impl Clock {
    /// Neither what the PS3 shows nor its time without zones is right. When one of them is, its time zone is set to
    /// something else, and only a person can say which one they meant.
    fn is_wrong(&self) -> bool {
        self.shown.is_some() && matches!(self.state, State::Off | State::Lost)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
struct Plan {
    keep: bool,
    /// The time zone of whoever turned it on, in minutes: summer time may move it by one hour.
    zone: i32,
}

pub struct Care {
    path: PathBuf,
    plans: Mutex<HashMap<String, Plan>>,
    /// Where the page was opened last. The engine itself may run on a server, which often has no time zone.
    zone: Mutex<Option<i32>>,
    corrected: Mutex<HashMap<String, Instant>>,
}

impl Care {
    pub fn open(state: &Path) -> Arc<Self> {
        let path = state.join("clock.json");
        let plans = Mutex::new(store::load(&path).unwrap_or_default());
        Arc::new(Self { path, plans, zone: Mutex::default(), corrected: Mutex::default() })
    }

    /// The time zone to go by: the one that was just told, or the last one.
    pub fn zone(&self, told: Option<i32>) -> Option<i32> {
        let mut last = self.zone.lock().unwrap();
        if let Some(told) = told.filter(|z| (-840..=840).contains(z)) {
            *last = Some(told);
        }
        *last
    }

    fn plan(&self, console: &str) -> Option<Plan> {
        self.plans.lock().unwrap().get(console).filter(|p| p.keep).cloned()
    }

    pub fn set_keep(&self, console: &str, keep: bool, zone: i32) -> std::io::Result<()> {
        let mut plans = self.plans.lock().unwrap();
        plans.insert(console.into(), Plan { keep, zone });
        store::save(&self.path, &*plans, true)
    }

    /// What there is to say about the clock, after it was set when somebody wants it kept right. Only in a quiet menu.
    pub async fn look(
        &self,
        console: &Console,
        ftp: &mut Ftp,
        info: &Info<'_>,
        told: Option<i32>,
        quiet: bool,
    ) -> Option<Clock> {
        let plan = self.plan(&console.id);
        let here = self.zone(told).or(plan.as_ref().map(|p| p.zone));
        let now = (now_ms() / 1000) as i64;
        let seen = clock(info, now, here, plan.is_some())?;
        if let (Some(zone), Some(shown)) = (seen.zone, seen.shown) {
            // The helper has to know it for the day it has no computer to ask.
            if seen.itself && shown.abs() <= 5 * 60 && info.number("lead") != Some(zone) {
                let _ = ftp.ask(&format!("XCLOCK auto on {zone}")).await;
            }
        }
        let Some(plan) = plan.filter(|_| quiet) else { return Some(seen) };
        // By the clock of whoever wanted this, not of somebody who looks from another part of the world.
        let here = here.filter(|h| (h - plan.zone).abs() <= 60).unwrap_or(plan.zone);
        let Some(there) = info.ahead() else { return Some(seen) };
        if !clock(info, now, Some(here), true).is_some_and(|c| c.is_wrong()) {
            return Some(seen);
        }
        {
            let mut corrected = self.corrected.lock().unwrap();
            if corrected.get(&console.id).is_some_and(|at| at.elapsed() < NOT_AGAIN) {
                return Some(seen);
            }
            corrected.insert(console.id.clone(), Instant::now());
        }
        if set(ftp, there - i64::from(here)).await.is_err() {
            return Some(seen);
        }
        log::note(&format!("The PS3's clock was {} s off and was set", seen.world));
        let line = ftp.ask("XINFO").await.ok()?;
        clock(&Info::read(&line), (now_ms() / 1000) as i64, Some(here), true)
    }
}

/// So that the PS3 shows the right time. `zone`: how many minutes its time zone is ahead of the one here.
async fn set(ftp: &mut Ftp, zone: i64) -> Result<(), FtpError> {
    let now = ((now_ms() + 500) / 1000) as i64;
    ftp.ask(&format!("XCLOCK set {}", now - zone * 60)).await.map(drop)
}

/// What a person asked for: `here` is their time zone.
pub async fn clock_now(
    ftp: &mut Ftp,
    here: i32,
    set_it: bool,
    itself: Option<bool>,
) -> Result<(), FtpError> {
    let line = ftp.ask("XINFO").await?;
    let info = Info::read(&line);
    let there = info.ahead().ok_or_else(|| {
        FtpError::Protocol("the PS3 does not say which time zone it is set to".into())
    })?;
    let zone = there - i64::from(here);
    if set_it {
        set(ftp, zone).await?;
    }
    match itself {
        Some(true) => ftp.ask(&format!("XCLOCK auto on {zone}")).await.map(drop),
        Some(false) => ftp.ask("XCLOCK auto off").await.map(drop),
        None => Ok(()),
    }
}

/// The loader starts this file together with the PS3.
const KEPT: &str = "/dev_hdd0/tmp/ps3upload/helper.sprx";
/// Per console: the version that is known to be there; empty: none.
static THERE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// Puts the helper onto the PS3's drive while it has something to do there without a computer, and takes it away when not.
pub async fn keep_helper(console: &Console, ftp: &mut Ftp, alone: bool) -> Result<(), FtpError> {
    let (Some(ours), Some(file)) = (helper::version("helper"), helper::plugin("helper")) else {
        return Ok(());
    };
    // A newer one, from another computer, brings its own.
    if ftp.helper() != Some(ours.as_str()) {
        return Ok(());
    }
    let wanted = if alone { ours } else { String::new() };
    if THERE.lock().unwrap().get_or_insert_default().get(&console.id) == Some(&wanted) {
        return Ok(());
    }
    let (have, length) = (ftp.size(KEPT).await?, file.len() as u64);
    if !alone {
        if have.is_some() {
            ftp.delete_file(KEPT).await?;
        }
    } else {
        let sum = twox_hash::XxHash64::oneshot(0, &file);
        if have != Some(length) || ftp.sum(KEPT, 0, length).await? != sum {
            let new = format!("{KEPT}.new");
            let mut up = ftp.store(&new, 0).await?;
            up.write(&file).await?;
            up.finish().await?;
            if ftp.sum(&new, 0, length).await? != sum {
                return Err(FtpError::Protocol("the helper did not arrive whole".into()));
            }
            if have.is_some() {
                ftp.delete_file(KEPT).await?;
            }
            ftp.rename(&new, KEPT).await?;
        }
    }
    THERE.lock().unwrap().get_or_insert_default().insert(console.id.clone(), wanted);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_798_400_000;

    #[test]
    fn the_helper_says_it_in_these_words() {
        let fan = include_str!("../../../../ps3/helper/source/helper_fan.h");
        let main = include_str!("../../../../ps3/helper/source/main.c");
        for said in SAID {
            assert!([fan, main].iter().any(|s| s.contains(&format!("\"550 {said}\""))), "{said}");
        }
    }

    fn line(off: i64, zone: i64, summer: i64) -> String {
        format!("cpu=66 policy=1 time={} zone={zone} summer={summer} itself=1", NOW + off)
    }

    fn see(off: i64, zone: i64, summer: i64, here: i32) -> Clock {
        clock(&Info::read(&line(off, zone, summer)), NOW, Some(here), false).unwrap()
    }

    #[test]
    fn what_the_ps3_shows_counts() {
        let say = |c: Clock| (c.state, c.minutes, c.is_wrong());
        // The owner's: an hour behind, and its summer time makes up for it.
        let c = see(-3654, -300, 60, -300);
        assert_eq!((c.shown, c.zone), (Some(-54), Some(60)));
        assert_eq!(say(c), (State::Zone, 60, false));
        assert_eq!(say(see(12, 60, 0, 60)), (State::Right, 0, false));
        assert_eq!(say(see(3, 540, 0, 60)), (State::Elsewhere, 480, false));
        // Two different zones, and still a wrong clock.
        assert_eq!(say(see(-3900, -300, 60, -300)), (State::Off, 5, true));
        assert_eq!(say(see(-7200, 60, 0, 60)), (State::Off, 120, true));
        assert!(see(61, 60, 0, 60).is_wrong() && !see(59, 60, 0, 60).is_wrong());
        let c = see(1_104_537_600 - NOW, 60, 0, 60);
        assert!(c.state == State::Lost && c.is_wrong());
    }

    #[test]
    fn what_is_not_known_is_not_judged() {
        let see = |line: &str, here| clock(&Info::read(line), NOW, here, false);
        let c = see(&format!("time={}", NOW + 9000), Some(60)).unwrap();
        assert_eq!((c.state, c.shown, c.world, c.is_wrong()), (State::Unknown, None, 9000, false));
        let c = see(&line(9000, 60, 0), None).unwrap();
        assert_eq!((c.state, c.shown, c.is_wrong()), (State::Unknown, None, false));
        // It was reset, that is certain; what it should show is not.
        let c = see("time=1104537600", Some(60)).unwrap();
        assert_eq!((c.state, c.is_wrong()), (State::Lost, false));
        assert_eq!(see("cpu=60", Some(0)), None);
    }

    #[test]
    fn the_fan() {
        let see =
            |text: &str| fan(&Info::read(text)).map(|f| (f.choice, f.holder, f.keep, f.trouble));
        assert_eq!(
            see("policy=1 choice=balanced keep=0 trouble=0"),
            Some(("balanced".into(), "ps3", None, false))
        );
        assert_eq!(
            see("policy=2 choice=65 keep=65 trouble=0"),
            Some(("65".into(), "ours", Some(65), false))
        );
        assert_eq!(
            see("policy=2 choice=auto keep=0 trouble=1"),
            Some(("auto".into(), "other", None, true))
        );
        assert_eq!(see("policy=0 choice=auto keep=0 trouble=0"), None);
        assert_eq!(see("policy=1"), None);
        assert!(Info::read("choice=cool itself=0").works_alone());
        assert!(!Info::read("choice=auto itself=0").works_alone() && !Info::read("").works_alone());
    }

    #[test]
    fn remembers_the_zone_and_the_plan() {
        let dir = tempfile::tempdir().unwrap();
        let care = Care::open(dir.path());
        assert_eq!(
            (care.zone(None), care.zone(Some(9999)), care.zone(Some(-300))),
            (None, None, Some(-300))
        );
        assert_eq!(care.zone(None), Some(-300));
        care.set_keep("a", true, 60).unwrap();
        care.set_keep("b", false, 60).unwrap();
        let care = Care::open(dir.path());
        assert_eq!(care.plan("a"), Some(Plan { keep: true, zone: 60 }));
        assert_eq!((care.plan("b"), care.plan("c")), (None, None));
    }
}
