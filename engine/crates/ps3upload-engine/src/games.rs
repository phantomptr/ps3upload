//! Starting and closing games on the PS3, disc images, a game's page, and what may be tidied up.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use ps3upload_core::ftp::{Ftp, FtpError};
use ps3upload_core::iso;
use ps3upload_core::paths;
use ps3upload_core::pkg::{self, sfo_text};
use serde::Serialize;
use tokio::time::{sleep, Instant};

use crate::discs;
use crate::library::{self, GAMES, SFO};
use crate::store::Console;
use crate::transfer::connect;

/// What runs on the PS3.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct Running {
    /// `menu`, `game`, or `busy`: something starts or ends, or is open in the menu.
    pub state: &'static str,
    pub id: Option<String>,
    pub title: Option<String>,
}

/// What is in the PS3's drive.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct InDrive {
    /// `none`, `real` for a disc, or an image: `ps3`, `ps2`, `ps1`, `bd`, `dvd`.
    pub what: String,
    pub path: Option<String>,
}

/// Consoles that start or close a game now; `true`: that is done, and the PS3's menu is on its way back. Until that is over they are asked nothing about it.
static BUSY: Mutex<Option<HashMap<String, bool>>> = Mutex::new(None);
/// So long the next one waits for the menu to come back after a game.
const COMES: Duration = Duration::from_secs(60);
/// So long nobody asks a PS3 anything once its game is gone.
const LEFT_ALONE: Duration = Duration::from_secs(7);

pub struct Busy(String);

impl Busy {
    pub fn begin(console: &str) -> Result<Self, String> {
        let mut all = BUSY.lock().unwrap();
        let all = all.get_or_insert_default();
        if all.contains_key(console) {
            return Err("The PS3 is starting or closing something. Wait a moment".into());
        }
        all.insert(console.into(), false);
        Ok(Self(console.into()))
    }

    /// The same, but the menu may first come back after a game.
    pub async fn enter(console: &str) -> Result<Self, String> {
        let end = Instant::now() + COMES;
        loop {
            let comes = BUSY.lock().unwrap().as_ref().and_then(|all| all.get(console).copied());
            if comes != Some(true) || Instant::now() > end {
                return Self::begin(console);
            }
            sleep(Duration::from_millis(250)).await;
        }
    }

    /// Whether nothing starts or closes any more, after a while.
    pub async fn over(console: &str) -> bool {
        let end = Instant::now() + COMES;
        while Self::is(console) {
            if Instant::now() > end {
                return false;
            }
            sleep(Duration::from_millis(250)).await;
        }
        true
    }

    fn comes_back(&self) {
        if let Some(comes) = BUSY.lock().unwrap().get_or_insert_default().get_mut(&self.0) {
            *comes = true;
        }
    }

    /// Nobody connects to a PS3 that goes down.
    pub fn keep(self, time: Duration) {
        tokio::spawn(async move {
            sleep(time).await;
            drop(self);
        });
    }

    /// Holds it until the PS3 is itself again. The PS3 says that a game is gone some 6 s before all of its menu is back, and
    /// Remote Play must not be asked for in between.
    pub fn until_it_is_back(self, c: Console) {
        self.comes_back();
        tokio::spawn(async move {
            // Every question takes memory and looks at the menu while it puts itself together again: none for a while.
            sleep(LEFT_ALONE).await;
            let end = Instant::now() + Duration::from_secs(30);
            while Instant::now() < end {
                sleep(Duration::from_secs(1)).await;
                let Ok(mut ftp) = connect(&c).await else { continue };
                let now = running(&mut ftp).await;
                ftp.quit().await;
                match now.map(|r| r.state) {
                    Ok("menu") => {
                        sleep(Duration::from_secs(2)).await;
                        break;
                    }
                    Ok("game") => break, // it was not closed
                    _ => {}
                }
            }
            drop(self);
        });
    }

    pub fn is(console: &str) -> bool {
        BUSY.lock().unwrap().as_ref().is_some_and(|all| all.contains_key(console))
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.lock().unwrap().get_or_insert_default().remove(&self.0);
    }
}

fn running_of(answer: &str) -> Running {
    let mut words = answer.trim().splitn(3, ' ');
    let state = match words.next() {
        Some("menu") => "menu",
        Some("game") => "game",
        _ => "busy",
    };
    let id = words.next().filter(|id| *id != "-" && !id.is_empty()).map(str::to_string);
    let title = words.next().map(str::trim).filter(|t| !t.is_empty()).map(str::to_string);
    Running { state, id, title }
}

pub async fn running(ftp: &mut Ftp) -> Result<Running, FtpError> {
    Ok(running_of(&ftp.ask("XGAME ask").await?))
}

pub async fn in_drive(ftp: &mut Ftp) -> Result<InDrive, FtpError> {
    let answer = ftp.ask("XDISC ask").await?;
    let (what, path) = answer.trim().split_once(' ').unwrap_or((answer.trim(), ""));
    Ok(InDrive { what: what.into(), path: (!path.is_empty()).then(|| path.to_string()) })
}

/// Loads a disc image. The helper takes the one before out.
pub async fn load_disc(ftp: &mut Ftp, path: &str) -> Result<(), String> {
    let system = discs::system_of(path)
        .ok_or("This is not a disc image in one of the PS3's folders for them")?;
    let mut word = system.word().unwrap_or("ps3").to_string();
    if matches!(system, iso::System::Ps1 | iso::System::Ps2) {
        let stem = path.rsplit_once('.').map_or(path, |(stem, _)| stem);
        for ending in ["cue", "CUE"] {
            let cue = library::small(ftp, &format!("{stem}.{ending}"), 64 * 1024).await;
            if let Some(cue) = cue.map_err(|e| e.to_string())? {
                let starts = iso::tracks(&String::from_utf8_lossy(&cue))?;
                let starts: Vec<String> = starts.iter().map(u32::to_string).collect();
                word = format!("{word} {}", starts.join(","));
                break;
            }
        }
    }
    let answer =
        ftp.ask_slowly(&format!("XDISC {word} {path}")).await.map_err(|e| e.to_string())?;
    if answer.trim() == "unseen" {
        return Err("The PS3 loaded this disc image but shows no disc. The image may be damaged, or still encrypted".into());
    }
    Ok(())
}

/// Starts a game of the internal drive, a disc image, or (nothing) the disc that is in the drive.
pub async fn start(ftp: &mut Ftp, path: Option<&str>) -> Result<(), String> {
    let line = match path {
        Some(path) if paths::parent(path) == GAMES => format!("XGAME start {path}"),
        Some(path) => {
            load_disc(ftp, path).await?;
            "XGAME disc".into()
        }
        None => "XGAME disc".into(),
    };
    let mut started = ftp.ask_slowly(&line).await;
    // Seen once on a real PS3: its menu took no notice of the press. The next one worked.
    let ignored = started.as_ref().is_err_and(|e| e.to_string().contains("did not start it"));
    if ignored && running(ftp).await.is_ok_and(|now| now.state == "menu") {
        crate::log::note("The PS3 did not start it: once more");
        started = ftp.ask_slowly(&line).await;
    }
    started.map(|_| ()).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Use {
    Free,
    /// Something starts, and it is not known yet what.
    Unknown,
    Runs,
}

pub const RUNS: &str = "This game runs on the PS3 now, or something is starting. Close it first";

/// Whether this may be changed or deleted now: not the game that runs, and not the disc it runs from.
pub async fn check_idle(ftp: &mut Ftp, path: &str) -> Result<(), String> {
    match in_use(ftp, path).await.map_err(|e| e.to_string())? {
        Use::Free => Ok(()),
        _ => Err(RUNS.into()),
    }
}

pub async fn in_use(ftp: &mut Ftp, path: &str) -> Result<Use, FtpError> {
    let game = path.strip_prefix(GAMES).and_then(|rest| rest.strip_prefix('/'));
    let game = game.and_then(|rest| rest.split('/').next());
    if !ftp.can_play() || (game.is_none() && discs::system_of(path).is_none()) {
        return Ok(Use::Free);
    }
    let now = running(ftp).await?;
    if now.state == "menu" {
        return Ok(Use::Free);
    }
    Ok(match (game, &now.id) {
        (Some(game), Some(id)) if game.starts_with(id.as_str()) => Use::Runs,
        (Some(_), Some(_)) => Use::Free,
        (Some(_), None) => Use::Unknown,
        (None, _) => {
            let disc = in_drive(ftp).await?.path.unwrap_or_default();
            // The image, or a folder that it is in.
            match disc == path || disc.starts_with(&format!("{path}/")) {
                true => Use::Runs,
                false => Use::Free,
            }
        }
    })
}

// ---- a game's page ------------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct Details {
    pub path: String,
    pub id: String,
    pub title: Option<String>,
    pub version: Option<String>,
    /// The oldest system software it runs on.
    pub needs: Option<String>,
    pub category: Option<String>,
    pub content_id: Option<String>,
    /// There is a program: it can be started.
    pub starts: bool,
    pub background: bool,
}

pub async fn details(ftp: &mut Ftp, path: &str) -> Result<Option<Details>, FtpError> {
    let Some(sfo) = library::small(ftp, &paths::join(path, "PARAM.SFO"), SFO).await? else {
        return Ok(None);
    };
    let text = |key: &str| sfo_text(&sfo, key);
    Ok(Some(Details {
        path: path.into(),
        id: paths::name(path).into(),
        title: text("TITLE").map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ")),
        version: text("APP_VER").or_else(|| text("VERSION")),
        needs: text("PS3_SYSTEM_VER").map(|v| system_version(&v)),
        category: text("CATEGORY"),
        content_id: text("CONTENT_ID"),
        starts: ftp.size(&format!("{path}/USRDIR/EBOOT.BIN")).await?.is_some()
            // The update of a disc game has a program too, but needs the disc.
            && text("CATEGORY").as_deref() != Some("GD"),
        background: ftp.size(&paths::join(path, "PIC1.PNG")).await?.is_some(),
    }))
}

/// `03.4100` is what the PS3 calls 3.41.
pub fn system_version(text: &str) -> String {
    let short = text.trim_start_matches('0').trim_end_matches('0');
    match short.split_once('.') {
        Some((major, minor)) => format!("{major}.{minor:0<2}"),
        None => text.into(),
    }
}

// ---- tidying up ---------------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Leftover {
    pub path: String,
    pub name: String,
    /// `package`: a .pkg that was sent; `waiting`: an install nobody finished on the PS3; `part`: of a transfer that is
    /// not on the list any more; `save`: one that a backup took the place of; `settings`: a copy from pairing.
    pub kind: &'static str,
    /// `None`: a folder, not measured yet.
    pub size: Option<u64>,
    pub modified: String,
}

const OURS: &str = "/dev_hdd0/tmp/ps3upload";
const PACKAGES: &str = "/dev_hdd0/packages";

/// What takes room and is of no use any more. `keep`: paths that transfers still need.
pub async fn leftovers(ftp: &mut Ftp, keep: &[String]) -> Result<Vec<Leftover>, FtpError> {
    let mut found = Vec::new();
    let needed = |path: &str| keep.iter().any(|k| k == path || k.starts_with(&format!("{path}/")));
    let mut look = |folder: &str,
                    entries: Vec<ps3upload_core::ftp::Entry>,
                    kind: &'static str,
                    which: &dyn Fn(&str, bool) -> bool| {
        for e in entries {
            let path = paths::join(folder, &e.name);
            if which(&e.name, e.dir) && !needed(&path) {
                let size = (!e.dir).then_some(e.size);
                found.push(Leftover { path, name: e.name, kind, size, modified: e.modified });
            }
        }
    };
    let is_part = |name: &str, dir: bool| !dir && name.contains(".ps3up");
    let mut entries = Vec::new();
    for folder in
        [PACKAGES, pkg::TASKS, &format!("{OURS}/install"), library::RESTORING, library::ASIDE, OURS]
    {
        let list = ftp.list(folder).await?.map(|l| l.entries).unwrap_or_default();
        entries.push((folder.to_string(), list));
    }
    for (folder, list) in entries {
        match folder.as_str() {
            PACKAGES => {
                look(&folder, list.clone(), "part", &is_part);
                look(&folder, list, "package", &|n, dir| {
                    !dir && n.to_ascii_lowercase().ends_with(".pkg")
                });
            }
            pkg::TASKS => look(&folder, list, "waiting", &|n, dir| dir && is_our_task(n)),
            OURS => look(&folder, list, "settings", &|n, dir| {
                !dir && n.starts_with("xRegistry.") && n.ends_with(".sys")
            }),
            library::ASIDE => look(&folder, list, "save", &|_, dir| dir),
            _ => look(&folder, list, "part", &|_, dir| dir),
        }
    }
    let mut roots = Vec::new();
    for drive in ftp.list("/").await?.map(|l| l.entries).unwrap_or_default() {
        let drive = format!("/{}", drive.name);
        if paths::check_change(&format!("{drive}/x")).is_err() {
            continue;
        }
        for system in iso::System::ALL {
            roots.push(format!("{drive}/{}", system.folder()));
        }
    }
    for folder in roots {
        let list = ftp.list(&folder).await?.map(|l| l.entries).unwrap_or_default();
        look(&folder, list, "part", &is_part);
    }
    Ok(found)
}

/// Our installs have numbers of their own: the PS3 counts its from 1.
fn is_our_task(name: &str) -> bool {
    name.parse::<u32>().is_ok_and(|n| n >= pkg::FIRST_TASK)
}

/// Whether this may be deleted from the list above.
pub fn is_leftover(path: &str) -> bool {
    let (folder, name) = (paths::parent(path), paths::name(path));
    if name.contains(".ps3up") {
        return paths::check_remove(path).is_ok();
    }
    match folder {
        PACKAGES => name.to_ascii_lowercase().ends_with(".pkg"),
        pkg::TASKS => is_our_task(name),
        OURS => name.starts_with("xRegistry.") && name.ends_with(".sys"),
        library::ASIDE | library::RESTORING => true,
        _ => folder == format!("{OURS}/install"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_runs() {
        assert_eq!(running_of("menu").state, "menu");
        assert_eq!(running_of("busy").state, "busy");
        let game = running_of("game BLUS30000 A Game");
        assert_eq!(
            (game.state, game.id.as_deref(), game.title.as_deref()),
            ("game", Some("BLUS30000"), Some("A Game"))
        );
        assert_eq!(running_of("game"), Running { state: "game", ..Running::default() });
        assert_eq!(running_of("game - ").id, None);
    }

    #[test]
    fn one_start_at_a_time() {
        let first = Busy::begin("test").unwrap();
        assert!(Busy::is("test") && !Busy::is("other") && Busy::begin("test").is_err());
        drop(first);
        assert!(!Busy::is("test") && Busy::begin("test").is_ok());
    }

    #[tokio::test]
    async fn the_next_waits_for_the_menu() {
        let first = Busy::begin("comes").unwrap();
        assert!(Busy::enter("comes").await.is_err(), "it still closes");
        first.comes_back();
        first.keep(Duration::from_millis(400));
        let began = Instant::now();
        assert!(Busy::enter("comes").await.is_ok());
        assert!(began.elapsed() >= Duration::from_millis(400));
        assert!(Busy::over("comes").await);
    }

    #[test]
    fn only_leftovers_go() {
        for yes in [
            "/dev_hdd0/packages/a.PKG",
            "/dev_hdd0/vsh/game_pkg/80000002",
            "/dev_usb000/PS3ISO/a.iso.ps3up1-1",
            "/dev_hdd0/tmp/ps3upload/xRegistry.1.sys",
        ] {
            assert!(is_leftover(yes), "{yes}");
        }
        for no in [
            "/dev_hdd0/packages/a.txt",
            "/dev_hdd0/vsh/game_pkg/1",
            "/dev_hdd0/vsh/x.ps3up1",
            "/dev_hdd0/game/A",
            "/dev_hdd0/tmp/ps3upload/loader",
            "/",
        ] {
            assert!(!is_leftover(no), "{no}");
        }
    }

    #[test]
    fn system_versions() {
        for (text, short) in
            [("03.4100", "3.41"), ("04.0000", "4.00"), ("01.9000", "1.90"), ("x", "x")]
        {
            assert_eq!(system_version(text), short);
        }
    }
}
