//! Plays the PS3 from this computer, over one WebSocket.
//!
//! The controller is our play plugin on the PS3 (ps3/play). The picture and the sound are the PS3's own
//! Remote Play ([`premo`]), which works only for a device that was paired with the PS3. Without one, the
//! plugin can read the menu's picture out of the video memory: slower, without sound, and not in games.
//!
//! The page sends seven bytes, a [`PadState`], whenever something changes. It gets text, `{"type": ...}`:
//! `ready` once, then `reset` (the picture starts anew, also about every 20 s; for the large pictures as soon as the page
//! says `again`, because they are damaged) or `error` (it is over); and binary: a kind (1
//! picture, 2 a picture that needs no other before it, 3 sound; 5 and 6 are pictures as 1 and 2, but MPEG-4 instead of
//! H.264: the large ones, for `mpeg4.ts`), the PS3's clock (4 bytes), the data; or 4,
//! width and height of the menu's picture (2 bytes each; 0: a game has the screen), 0 or 1 (it has the even or
//! the odd lines of it), how many points and lines of the screen there are for each of its own and which of them this one
//! is (across, down), and these lines as a JPEG of half that height. `menu.ts` puts them together.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use ps3upload_core::premo::{
    self, GoodBye, Packet, PadState, Paired, PremoError, Session, PAD_AT_REST,
};
use serde::Serialize;
use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch, Mutex, Notify};
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::{interval, sleep, sleep_until, timeout, Instant, MissedTickBehavior};

use crate::store::Console;
use crate::transfer::{address, connect};
use crate::{helper, log, store};

const FOLDER: &str = "/dev_hdd0/tmp/ps3upload";
const FILE: &str = "/dev_hdd0/tmp/ps3upload/play.sprx";
/// The plugin is two above the helper: 9142.
const PLUGIN_ABOVE_HELPER: u16 = 2;
const WAIT: Duration = Duration::from_secs(3);
/// Pairing copies the PS3's settings file, writes and reads it again. An answer that came too late would leave
/// the PS3 without the restart it needs.
const PAIRS: Duration = Duration::from_secs(45);
/// Leading the PS3's menu to Remote Play, and until the page there is open.
const OPENS: Duration = Duration::from_secs(25);
/// Open, it still needs a moment before it takes a connection.
const ANSWERS: u32 = 12;
/// So long the menu gets when it did not open Remote Play, before it is asked once more.
const MENU_COMES: Duration = Duration::from_secs(5);
/// It refuses who did not search for it first; just opened, it takes connections before it hears searches.
const NO_SEARCH_YET: &str = "80029841";
const ANSWERS_EVERY: Duration = Duration::from_millis(500);
/// The plugin talks to one computer at a time. A short question about pairing must not make Play fail.
static QUESTION: Mutex<()> = Mutex::const_new(());
/// The plugin hangs up after 25 s without a word, so that no button stays pressed (a minute before play 0.0.20).
const STILL_HERE: Duration = Duration::from_secs(10);
/// How often the PS3's Remote Play wants to hear from the controller.
const PAD_EVERY: Duration = Duration::from_millis(16);
/// Some PS3s damage the picture 20 to 45 s into every session. A new one starts clean, and is there in a
/// fraction of a second.
const RENEW: Duration = Duration::from_secs(19);
/// The page sees at once when a large picture is damaged, and says so (`again`): in four sessions of 52 to 75 s that
/// was after 24, 26, 29 and 38 s. So a session may last until then. From this time on it ends before, in a moment when nobody
/// presses anything: the picture stands still for half a second.
const QUIET_FROM: Duration = Duration::from_secs(21);
const QUIET: Duration = Duration::from_millis(1200);
/// When the page says nothing at all.
const LONGEST: Duration = Duration::from_secs(60);
/// The PS3 also hangs up when a game starts or ends, and its Remote Play answers again only when that is ready.
const COMES_BACK: Duration = Duration::from_secs(45);
/// A game that starts breaks it once to three times. One that broke it every 10 s was connected to again for minutes, and the PS3
/// went away when it was closed (2026-12-31).
const DROPS: u32 = 6;
const DROPS_WITHIN: Duration = Duration::from_secs(20);
const DROPS_SAYS: &str = "The PS3 keeps ending Remote Play, so PS3Upload stopped trying. This game may not allow it. The controller also works without the picture";
const COMES_BACK_WAIT: Duration = Duration::from_millis(700);
/// So long nobody connects after a game hung up that had been running.
const GAME_ENDS: Duration = Duration::from_secs(10);
/// From then on the page says that it waits.
const SAYS_SO: u32 = 2;
/// A session that ends sooner than this did not work.
const TOO_SHORT: Duration = Duration::from_secs(3);

/// The most pictures of the menu in a second; the PS3 is slower (about 12).
const MENU_EVERY: Duration = Duration::from_millis(33);
const MENU_IN_GAME: Duration = Duration::from_secs(1);
/// No picture is larger than this.
const LARGEST_MENU: usize = 1 << 20;

struct Plugin {
    /// The next picture is on its way already.
    asked: bool,
    from: BufReader<OwnedReadHalf>,
    to: Arc<Mutex<OwnedWriteHalf>>,
}

impl Plugin {
    /// `None`: nothing answers there.
    async fn reach(at: SocketAddr) -> Result<Option<(Self, String)>, String> {
        let Ok(Ok(stream)) = timeout(WAIT, TcpStream::connect(at)).await else { return Ok(None) };
        let _ = stream.set_nodelay(true);
        let (from, to) = stream.into_split();
        let mut plugin =
            Self { asked: false, from: BufReader::new(from), to: Arc::new(Mutex::new(to)) };
        // It talks to one computer at a time; the next one is let in but hears nothing.
        let hello =
            plugin.line().await.map_err(|_| "Another computer or window plays this PS3 now")?;
        let version =
            hello.strip_prefix("PS3Upload play ").ok_or("Something else answers there")?;
        let version = version.to_string();
        Ok(Some((plugin, version)))
    }

    async fn line(&mut self) -> Result<String, String> {
        self.line_within(WAIT).await
    }

    async fn line_within(&mut self, wait: Duration) -> Result<String, String> {
        let mut line = String::new();
        match timeout(wait, self.from.read_line(&mut line)).await {
            Ok(Ok(n)) if n > 0 => Ok(line.trim().to_string()),
            _ => Err("The PS3 stopped answering".into()),
        }
    }

    async fn send(&self, line: &str) -> std::io::Result<()> {
        self.to.lock().await.write_all(format!("{line}\n").as_bytes()).await
    }

    /// Every other line of the menu: its width and height, then what the page is told about it, and a JPEG.
    async fn menu(&mut self) -> Result<(u16, u16, Vec<u8>), String> {
        if !std::mem::take(&mut self.asked) {
            self.send("SCREEN").await.map_err(|e| e.to_string())?;
        }
        let line = self.line().await?;
        let words: Vec<&str> = line.split(' ').collect();
        let ["SCREEN", w, h, first, step, right, down] = words[..] else {
            return Err("The PS3 answered something else than a picture".into());
        };
        let small = |n: &str| n.parse::<u8>();
        let (Ok(w), Ok(h), Ok(first), Ok(step), Ok(right), Ok(down)) = (
            w.parse::<u16>(),
            h.parse::<u16>(),
            small(first),
            small(step),
            small(right),
            small(down),
        ) else {
            return Err("The PS3 answered something else than a picture".into());
        };
        if w == 0 {
            return Ok((w, h, Vec::new())); // a game has the screen
        }
        // Asked for now, the next one follows without a pause.
        self.send("SCREEN").await.map_err(|e| e.to_string())?;
        self.asked = true;
        let mut data = vec![first, step, right, down];
        // It comes in parts, each after its length, up to an empty one.
        let parts = async {
            loop {
                let part = usize::from(self.from.read_u16().await?);
                if part == 0 || data.len() + part > LARGEST_MENU {
                    break;
                }
                let had = data.len();
                data.resize(had + part, 0);
                self.from.read_exact(&mut data[had..]).await?;
            }
            std::io::Result::Ok(())
        };
        match timeout(STILL_HERE, parts).await {
            Ok(Ok(())) if data.ends_with(&[0xFF, 0xD9]) => Ok((w, h, data)),
            Ok(Ok(())) => Err("The PS3 answered something else than a picture".into()),
            _ => Err("The PS3 stopped answering".into()),
        }
    }

    async fn paired(&mut self) -> Result<Vec<Paired>, String> {
        self.send("PAIRED").await.map_err(|e| e.to_string())?;
        let mut all = Vec::new();
        loop {
            let line = self.line().await?;
            if line == "END" {
                return Ok(all);
            }
            if let Some(why) = line.strip_prefix("ERROR ") {
                return Err(format!("The PS3 says: {why}"));
            }
            all.extend(Paired::parse(&line));
        }
    }

    /// Opens or closes Network > Remote Play on the PS3.
    async fn remote(&mut self, what: &str) -> Result<(), String> {
        self.send(&format!("REMOTE {what}")).await.map_err(|e| e.to_string())?;
        let answer = self.line_within(OPENS).await?;
        match answer.strip_prefix("ERROR ") {
            Some(why) => Err(why.to_string()),
            None => Ok(()),
        }
    }

    async fn many(&mut self, command: &str) -> Result<Vec<String>, String> {
        self.send(command).await.map_err(|e| e.to_string())?;
        let mut lines = Vec::new();
        loop {
            let line = self.line().await?;
            if line == "END" {
                return Ok(lines);
            }
            if let Some(why) = line.strip_prefix("ERROR ") {
                return Err(format!("The PS3 says: {why}"));
            }
            lines.push(line);
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PairSlot {
    pub slot: u8,
    pub state: &'static str,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PairingView {
    pub slots: Vec<PairSlot>,
    pub paired: usize,
    pub free: usize,
    pub missing: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PairResult {
    pub paired: bool,
    pub restarted: bool,
    pub pairing: PairingView,
}

fn parse_slots(lines: &[String]) -> Result<PairingView, String> {
    let mut slots = Vec::new();
    for line in lines {
        let words: Vec<&str> = line.split_whitespace().collect();
        let ["SLOT", number, state] = words.as_slice() else {
            return Err("The PS3 sent an unexpected Remote Play slot".into());
        };
        let slot =
            number.parse::<u8>().map_err(|_| "The PS3 sent an odd slot number".to_string())?;
        let state: &'static str = match *state {
            "used" => "used",
            "free" => "free",
            "missing" => "missing",
            _ => return Err("The PS3 sent an unknown Remote Play slot state".into()),
        };
        slots.push(PairSlot { slot, state });
    }
    if slots.len() != 8 {
        return Err("The PS3 did not send all eight Remote Play slots".into());
    }
    slots.sort_by_key(|slot| slot.slot);
    Ok(PairingView {
        paired: slots.iter().filter(|slot| slot.state == "used").count(),
        free: slots.iter().filter(|slot| slot.state == "free").count(),
        missing: slots.iter().filter(|slot| slot.state == "missing").count(),
        slots,
    })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

async fn restart(c: &Console) -> Result<(), String> {
    let mut ftp = connect(c).await.map_err(|e| e.to_string())?;
    if ftp.helper().is_none() {
        return Err("PS3Upload's helper is not open on the PS3".into());
    }
    ftp.ask("XPOWER restart").await.map_err(|e| e.to_string())?;
    Ok(())
}

/// How the eight Remote Play device places look on the PS3. No device keys leave the PS3.
pub async fn pairing_status(c: &Console) -> Result<PairingView, String> {
    let _alone = QUESTION.lock().await;
    let mut plugin = plugin(c).await?;
    parse_slots(&plugin.many("SLOTS").await?)
}

/// Write one new Remote Play device through our plugin, then restart at once as the PS3 requires.
/// The caller must already have confirmed that the owner is at the PS3: this changes its settings.
pub async fn pair_remote(c: &Console) -> Result<PairResult, String> {
    let _alone = QUESTION.lock().await;
    let mut plugin = plugin(c).await?;
    let before = parse_slots(&plugin.many("SLOTS").await?)?;
    if before.free == 0 {
        return Err("All eight Remote Play places are in use; nothing was changed".into());
    }
    let mut random = [0u8; 38];
    getrandom::fill(&mut random).map_err(|e| format!("No secure random data: {e}"))?;
    random[0] = (random[0] & 0xFC) | 0x02; // a locally administered, unicast address
    let command =
        format!("PAIR {} {} {}", hex(&random[..6]), hex(&random[6..22]), hex(&random[22..]));
    let sent = plugin.send(&command).await.map_err(|e| e.to_string());
    let answer = match sent {
        Ok(()) => plugin.line_within(PAIRS).await,
        Err(e) => Err(e),
    };
    drop(plugin);
    match answer {
        Ok(answer) if answer.starts_with("DONE ") => {}
        Ok(answer) => return Err(format!("The PS3 did not pair the device: {answer}")),
        // The connection broke. When the device was written, the restart must still follow: the menu would write
        // its old settings over it.
        Err(why) if !was_paired(c, &random[6..22]).await? => return Err(why),
        Err(_) => {}
    }
    let restarted = match restart(c).await {
        Ok(()) => true,
        Err(e) => {
            log::note(&format!("Remote Play pairing was written, but restart failed: {e}"));
            false
        }
    };
    log::note("Remote Play pairing: wrote one free device and asked the PS3 to restart");
    let mut after = before;
    if let Some(slot) = after.slots.iter_mut().find(|slot| slot.state == "free") {
        slot.state = "used";
        after.paired += 1;
        after.free -= 1;
    }
    Ok(PairResult { paired: true, restarted, pairing: after })
}

/// Asks a PS3 that did not answer whether it has the device with this id.
async fn was_paired(c: &Console, id: &[u8]) -> Result<bool, String> {
    let mut last = String::new();
    for _ in 0..5 {
        sleep(Duration::from_secs(1)).await;
        match async { plugin(c).await?.paired().await }.await {
            Ok(all) => return Ok(all.iter().any(|p| p.id[..] == *id)),
            Err(why) => last = why,
        }
    }
    Err(format!(
        "The connection broke while this computer was being paired ({last}). Restart the PS3, then look here whether it is paired"
    ))
}

async fn send_pad(to: &Mutex<OwnedWriteHalf>, s: &PadState) -> std::io::Result<()> {
    let hex: Vec<String> = s.iter().map(|b| format!("{b:02x}")).collect();
    to.lock().await.write_all(format!("PAD {}\n", hex.join(" ")).as_bytes()).await
}

/// Connects to the plugin; puts it on the PS3 first when it is not there or is an old one.
async fn plugin(c: &Console) -> Result<Plugin, String> {
    let at = address(&c.host, c.helper_port.wrapping_add(PLUGIN_ABOVE_HELPER)).await?;
    let ours = helper::version("play").zip(helper::plugin("play"));
    if let Some((plugin, version)) = Plugin::reach(at).await? {
        // As with the helper, a newer one stays.
        if !ours.as_ref().is_some_and(|(v, _)| helper::is_newer(v, &version)) {
            return Ok(plugin);
        }
    }
    let (_, file) = ours.ok_or("This build of PS3Upload has no parts for the PS3 inside")?;
    let mut ftp = connect(c).await.map_err(|e| e.to_string())?;
    if ftp.helper().is_none() {
        return Err("This needs PS3Upload on the PS3. Open it there, in the Game column".into());
    }
    let put = async {
        ftp.make_dir("/dev_hdd0/tmp").await.ok();
        ftp.make_dir(FOLDER).await.ok();
        let mut up = ftp.store(FILE, 0).await?;
        up.write(&file).await?;
        up.finish().await?;
        ftp.ask("XPLAY start").await
    };
    put.await.map_err(|e| e.to_string())?;
    ftp.quit().await;
    for _ in 0..20 {
        sleep(Duration::from_millis(250)).await;
        if let Some((plugin, _)) = Plugin::reach(at).await? {
            return Ok(plugin);
        }
    }
    Err("The controller was started on the PS3 but does not answer".into())
}

/// Remote Play's port, or for a pretend PS3 the one after the plugin's.
fn premo_port(c: &Console) -> u16 {
    if c.helper_port == ps3upload_core::discover::HELPER_PORT {
        premo::PORT
    } else {
        c.helper_port.wrapping_add(PLUGIN_ABOVE_HELPER + 1)
    }
}

/// How to end the session that runs. When PS3Upload is closed in the middle of it (a phone does that to apps), the
/// PS3 goes on with it and lets nobody else in: the next start ends it first.
fn last_session() -> PathBuf {
    store::default_dir().join("remote-play.json")
}

/// Ends the session this PS3Upload left open there, if there is one.
async fn end_the_last(at: SocketAddr) -> bool {
    let Some(last) = store::load::<GoodBye>(&last_session()).filter(|l| l.at == at) else {
        return false;
    };
    last.say().await;
    let _ = std::fs::remove_file(last_session());
    log::note("Ended a Remote Play session that was left open");
    true
}

/// A session with everything open.
struct Live {
    /// Counts from here for the PS3: the streams may take seconds more.
    since: Instant,
    session: Session,
    video: premo::Stream,
    audio: premo::Stream,
    pad: premo::Pad,
    /// Asks for a better picture, again and again; with the session that ends too.
    better: AbortHandle,
}

/// A PS3 that does not give a better picture says so in every session.
static KEEPS_ITS_RATE: AtomicBool = AtomicBool::new(false);

impl Live {
    async fn open(at: SocketAddr, device: &Paired) -> Result<Self, PremoError> {
        let session = Session::open(at, device, "PS3Upload").await?;
        let since = Instant::now();
        let streams = async {
            let (video, audio) = tokio::try_join!(session.video(), session.audio())?;
            Ok::<_, PremoError>((video, audio, session.pad().await?))
        };
        match streams.await {
            Ok((video, audio, pad)) => {
                let _ = store::save(&last_session(), &session.good_bye(), false);
                // The picture need not wait for it: the PS3 often drops the first request.
                let asks = session.clone();
                let better = tokio::spawn(async move {
                    match asks.best_rate().await {
                        Err(e) if !KEEPS_ITS_RATE.swap(true, Ordering::Relaxed) => {
                            log::note(&format!("The PS3 keeps its usual bitrate: {e}"));
                        }
                        _ => {}
                    }
                })
                .abort_handle();
                Ok(Self { since, session, video, audio, pad, better })
            }
            Err(e) => {
                session.end().await;
                Err(e)
            }
        }
    }
}

/// `opened`: Remote Play was not open on the PS3, and we opened it.
async fn live(
    c: &Console,
    plugin: &mut Plugin,
    opened: &mut bool,
) -> Result<(SocketAddr, Paired, Live), String> {
    let devices = plugin.paired().await?;
    let mut last = "No device is paired with this PS3 for Remote Play yet, so it does not show its picture here. The controller works".to_string();
    let at = address(&c.host, premo_port(c)).await?;
    for device in devices {
        let mut try_it = Live::open(at, &device).await;
        if matches!(try_it, Err(PremoError::Busy)) && end_the_last(at).await {
            try_it = Live::open(at, &device).await;
        }
        if let (Err(PremoError::NotRunning(_)), false) = (&try_it, *opened) {
            let mut asked = plugin.remote("open").await;
            if matches!(&asked, Err(why) if why.contains("did not open")) {
                // Seen on a real PS3 right after a game was closed: its menu was not all there yet.
                sleep(MENU_COMES).await;
                asked = plugin.remote("open").await;
            }
            if let Err(why) = asked {
                log::note(&format!("Remote Play was not opened on the PS3: {why}"));
                return Err(format!(
                    "PS3Upload could not open Remote Play on the PS3: {why}. You can open it there: Network > Remote Play"
                ));
            }
            *opened = true;
            for _ in 0..ANSWERS {
                sleep(ANSWERS_EVERY).await;
                try_it = Live::open(at, &device).await;
                match &try_it {
                    Err(PremoError::NotRunning(_)) => {}
                    Err(PremoError::Refused(why)) if why.contains(NO_SEARCH_YET) => {}
                    _ => break,
                }
            }
        }
        match try_it {
            Ok(live) => return Ok((at, device, live)),
            Err(e @ (PremoError::NotRunning(_) | PremoError::Busy)) => return Err(e.to_string()),
            Err(e) => last = e.to_string(),
        }
    }
    Err(last)
}

enum Out {
    Packet(Packet),
    Menu(u16, u16, Vec<u8>),
    /// The PS3 hung up, and we wait until it lets us in again.
    Waiting,
    Over(String),
}

fn message(out: Out) -> Option<Message> {
    let binary = |kind: u8, clock: u32, data: Vec<u8>| {
        Some(Message::Binary([&[kind][..], &clock.to_be_bytes(), &data].concat().into()))
    };
    let text = |v: serde_json::Value| Some(Message::Text(v.to_string().into()));
    match out {
        Out::Packet(Packet::Video { clock, whole, data }) => {
            binary(1 + u8::from(whole), clock, data)
        }
        Out::Packet(Packet::Mpeg4 { clock, whole, data }) => {
            binary(5 + u8::from(whole), clock, data)
        }
        Out::Packet(Packet::Audio { clock, data }) => binary(3, clock, data),
        Out::Packet(Packet::Atrac3 { clock, data }) => binary(7, clock, data),
        Out::Menu(w, h, data) => binary(4, u32::from(w) << 16 | u32::from(h), data),
        Out::Packet(Packet::Reset) => text(json!({ "type": "reset" })),
        Out::Packet(Packet::Off) => text(json!({ "type": "error", "text": "The PS3 turns off" })),
        Out::Waiting => text(json!({ "type": "waiting" })),
        // Some old games send kinds that no browser plays.
        Out::Packet(Packet::Other(_)) => None,
        Out::Over(why) => {
            log::note(&format!("Play ended: {why}"));
            text(json!({ "type": "error", "text": why }))
        }
    }
}

/// How fast the PS3 gave its menu, for the log.
struct Pace {
    since: Instant,
    pictures: u32,
    bytes: usize,
    size: (u16, u16),
}

impl Drop for Pace {
    fn drop(&mut self) {
        let seconds = self.since.elapsed().as_secs_f32();
        let (w, h) = self.size;
        let each = self.pictures as f32 / seconds.max(0.001);
        let kb = self.bytes / 1024 / self.pictures.max(1) as usize;
        log::note(&format!(
            "The menu: {w}x{h}, {each:.1} pictures a second for {seconds:.0} s, {kb} KB each"
        ));
    }
}

/// Shows the menu until nobody listens or the PS3 is gone.
async fn show_menu(mut plugin: Plugin, to: mpsc::Sender<Out>) {
    let mut pace = Pace { since: Instant::now(), pictures: 0, bytes: 0, size: (0, 0) };
    loop {
        let start = Instant::now();
        let (out, wait) = match plugin.menu().await {
            Ok((w, h, data)) => {
                let wait = if w == 0 { MENU_IN_GAME } else { MENU_EVERY };
                if w > 0 {
                    pace.pictures += 1;
                    pace.bytes += data.len();
                    pace.size = (w, h);
                }
                (Out::Menu(w, h, data), wait)
            }
            Err(why) => (Out::Over(why), MENU_EVERY),
        };
        let over = matches!(out, Out::Over(_));
        if to.send(out).await.is_err() || over {
            return;
        }
        sleep_until(start + wait).await;
    }
}

/// Hands on what comes from the PS3 until it ends; says why.
async fn pump(mut stream: premo::Stream, to: mpsc::Sender<Out>) -> String {
    let mut unknown = false;
    loop {
        match stream.next().await {
            Ok(Packet::Other(kind)) => {
                if !std::mem::replace(&mut unknown, true) {
                    log::note(&format!(
                        "Remote Play sends something this cannot play: kind {kind:02X}"
                    ));
                }
            }
            Ok(packet) => {
                if to.send(Out::Packet(packet)).await.is_err() {
                    return String::new();
                }
            }
            Err(e) => return e.to_string(),
        }
    }
}

/// The buttons in the order they were pressed and let go. Each state lasts a moment on the PS3, or a quick press
/// would begin and end between two packets.
#[derive(Default)]
struct Buttons {
    now: [u8; 3],
    next: VecDeque<[u8; 3]>,
    /// How many packets `now` was in.
    sent: u32,
    /// When something was pressed, let go or moved last.
    touched: Option<Instant>,
    /// Something is held, a button or a stick.
    held: bool,
}

impl Buttons {
    const LASTS: u32 = 3; // packets: 48 ms
    const MOST: usize = 32;

    fn change(&mut self, pad: &PadState) {
        self.touched = Some(Instant::now());
        self.held = pad[..3] != [0; 3] || pad[3..].iter().any(|axis| axis.abs_diff(0x80) > 0x18);
        let new = [pad[0], pad[1], pad[2]];
        if *self.next.back().unwrap_or(&self.now) != new {
            if self.next.len() >= Self::MOST {
                self.next.clear();
            }
            self.next.push_back(new);
        }
    }

    /// The next packet has something new.
    fn is_due(&self) -> bool {
        self.sent >= Self::LASTS && !self.next.is_empty()
    }

    fn for_packet(&mut self) -> [u8; 3] {
        if self.sent >= Self::LASTS {
            if let Some(next) = self.next.pop_front() {
                (self.now, self.sent) = (next, 0);
            }
        }
        self.sent = self.sent.saturating_add(1);
        self.now
    }
}

type Pressed = Arc<std::sync::Mutex<Buttons>>;

async fn premo_pad(
    mut pad: premo::Pad,
    mut state: watch::Receiver<PadState>,
    pressed: Pressed,
) -> String {
    let mut every = interval(PAD_EVERY);
    every.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = every.tick() => {}
            // A button goes at once. Sticks, which move all the time, wait for their turn, and so does what follows a
            // press that did not last yet.
            Ok(()) = state.changed() => match pressed.lock().unwrap().is_due() {
                true => every.reset(),
                false => continue,
            },
        }
        let mut now = *state.borrow();
        now[..3].copy_from_slice(&pressed.lock().unwrap().for_packet());
        if let Err(e) = pad.send(&now).await {
            return e.to_string();
        }
    }
}

/// Until it is time for a new session. `again`: the page says that the pictures are damaged.
async fn time_for_another(start: Instant, large: bool, pressed: &Pressed, again: &Notify) {
    if !large {
        return sleep_until(start + RENEW).await;
    }
    loop {
        tokio::select! {
            // One from the session before may still be on its way.
            () = again.notified() => if start.elapsed() > TOO_SHORT { return },
            () = sleep(QUIET / 6) => {
                let still = {
                    let p = pressed.lock().unwrap();
                    !p.held && p.touched.is_none_or(|t| t.elapsed() > QUIET)
                };
                if start.elapsed() > LONGEST || (start.elapsed() > QUIET_FROM && still) {
                    return;
                }
            }
        }
    }
}

/// Plays one session after the other, until `state` has no sender any more or the PS3 does not come back.
async fn keep_playing(
    at: SocketAddr,
    device: Paired,
    mut now: Live,
    state: watch::Receiver<PadState>,
    pressed: Pressed,
    again: Arc<Notify>,
    to: mpsc::Sender<Out>,
) {
    let mut page = state.clone();
    let gone = async { while page.changed().await.is_ok() {} };
    tokio::pin!(gone);
    let mut short = 0;
    let mut drops = 0;
    // Since when the PS3 has not hung up.
    let mut steady = Instant::now();
    let mut well = Instant::now();
    let mut kind = String::new();
    loop {
        let start = now.since;
        let s = &now.session;
        let is = format!("{} {} {} {}", s.mode, s.video_codec, s.resolution, s.audio_codec);
        if is != kind {
            log::note(&format!("Remote Play sends: {is}"));
            kind = is;
        }
        let large = now.session.is_large();
        let in_game = now.session.mode == "GAME";
        let mut work = JoinSet::new();
        work.spawn(pump(now.video, to.clone()));
        work.spawn(pump(now.audio, to.clone()));
        work.spawn(premo_pad(now.pad, state.clone(), pressed.clone()));
        let mut why = tokio::select! {
            () = &mut gone => None,
            () = time_for_another(start, large, &pressed, &again) => Some(String::new()),
            ended = work.join_next() => Some(ended.and_then(Result::ok).unwrap_or_default()),
        };
        work.shutdown().await;
        now.better.abort();
        now.session.end().await;
        let _ = std::fs::remove_file(last_session());
        if start.elapsed() < TOO_SHORT {
            short += 1;
        } else {
            (short, well) = (0, Instant::now());
        }
        // Hung up by the PS3 again and again, soon after it was there: that is no game that starts. Sessions that we end
        // to have a clean picture do not count.
        let hung_up = why.as_deref().is_some_and(|w| !w.is_empty());
        let ran = steady.elapsed() >= DROPS_WITHIN;
        if hung_up {
            drops = if ran { 1 } else { drops + 1 };
        }
        if drops >= DROPS {
            log::note("Remote Play broke too often: not tried again");
            let _ = to.send(Out::Over(DROPS_SAYS.into())).await;
            return;
        }
        // A game that ran and then hung up has most likely ended, whoever ended it: the PS3 is left alone for a while.
        if in_game && hung_up && ran {
            let _ = to.send(Out::Waiting).await;
            tokio::select! {
                () = &mut gone => why = None,
                () = sleep(GAME_ENDS) => {}
            }
        }
        let mut next = None;
        for turn in short.. {
            if why.is_none() || well.elapsed() > COMES_BACK {
                break;
            }
            if turn == SAYS_SO {
                let _ = to.send(Out::Waiting).await;
            }
            if turn > 0 {
                tokio::select! {
                    () = &mut gone => { why = None; break }
                    () = sleep(COMES_BACK_WAIT) => {}
                }
            }
            // Not cut short when the page goes: a session nobody ends would keep the next one out.
            match Live::open(at, &device).await {
                Ok(live) => {
                    next = Some(live);
                    break;
                }
                Err(e) => why = Some(e.to_string()),
            }
        }
        let Some(live) = next else {
            if let Some(why) = why {
                let _ = to.send(Out::Over(why)).await;
            }
            return;
        };
        if !why.as_deref().unwrap_or_default().is_empty() {
            log::note(&format!("Remote Play came back after: {}", why.unwrap_or_default()));
        }
        if hung_up {
            steady = Instant::now();
        }
        now = live;
        let _ = to.send(Out::Packet(Packet::Reset)).await;
    }
}

/// What plays now, by console. On 2026-12-31 a real PS3 went away some 15 s after a game was closed, twice, while we
/// connected to its Remote Play again in the middle of that; closed without a session it stayed. So what plays ends first,
/// and nobody connects before the game is gone.
static ON_AIR: std::sync::Mutex<Vec<OnAir>> = std::sync::Mutex::new(Vec::new());
/// Remote Play that was opened by us and left open for a game that was closed.
static LEFT_OPEN: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

struct OnAir {
    console: String,
    number: u64,
    end: watch::Sender<bool>,
    /// It opens or closes Remote Play in the PS3's menu now: nothing else may press there.
    in_menu: Arc<AtomicBool>,
}

/// Takes it off the list however it ends.
struct Entry(u64, Arc<AtomicBool>);

impl Drop for Entry {
    fn drop(&mut self) {
        ON_AIR.lock().unwrap().retain(|o| o.number != self.0);
    }
}

fn on_air(console: &str) -> (Entry, watch::Receiver<bool>) {
    static NUMBER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let number = NUMBER.fetch_add(1, Ordering::Relaxed);
    let (end, ends) = watch::channel(false);
    let in_menu = Arc::new(AtomicBool::new(true));
    let mine = OnAir { console: console.into(), number, end, in_menu: in_menu.clone() };
    ON_AIR.lock().unwrap().push(mine);
    (Entry(number, in_menu), ends)
}

/// Before a game is started: what connects is through with the PS3's menu.
pub async fn is_open(console: &str) -> Result<(), String> {
    for _ in 0..300 {
        let opens = |o: &OnAir| o.console == console && o.in_menu.load(Ordering::Relaxed);
        if !ON_AIR.lock().unwrap().iter().any(opens) {
            return Ok(());
        }
        sleep(Duration::from_millis(100)).await;
    }
    Err("Remote Play is being opened on the PS3. Try again in a moment".into())
}

/// A page that does not read any more holds nothing up.
async fn tell(page: &mut WebSocket, what: Message) -> bool {
    matches!(timeout(Duration::from_secs(5), page.send(what)).await, Ok(Ok(())))
}

/// So long the PS3 gets after the last session, to be done with it.
const SETTLES: Duration = Duration::from_secs(3);

/// Ends what plays, before a game is closed. The caller holds `games::Busy`, so that nobody begins anew meanwhile.
/// `false`: it did not end, and the game must stay.
pub async fn end_for_a_close(console: &str) -> bool {
    let left = || {
        let all = ON_AIR.lock().unwrap();
        let mine: Vec<_> = all.iter().filter(|o| o.console == console).collect();
        for one in &mine {
            one.end.send_replace(true);
        }
        mine.len()
    };
    if left() == 0 {
        return true;
    }
    // One that is just being opened may take its time.
    for _ in 0..450 {
        sleep(Duration::from_millis(100)).await;
        if left() == 0 {
            sleep(SETTLES).await;
            return true;
        }
    }
    false
}

/// Plays until the page goes away or the PS3 does.
pub async fn run(mut page: WebSocket, c: Console, picture: bool, menu: bool) {
    let over = |why: String| message(Out::Over(why)).unwrap();
    let (entry, mut ends) = loop {
        // On the list first and then a look: so one that begins to close meanwhile finds it there.
        let mine = on_air(&c.id);
        if !crate::games::Busy::is(&c.id) {
            break mine;
        }
        drop(mine);
        let waits = crate::games::Busy::over(&c.id);
        tokio::pin!(waits);
        loop {
            tokio::select! {
                free = &mut waits => match free {
                    true => break,
                    false => {
                        let why = "The PS3 is starting or closing something. Wait a moment";
                        tell(&mut page, over(why.into())).await;
                        return;
                    }
                },
                got = page.recv() => if matches!(got, None | Some(Err(_) | Ok(Message::Close(_)))) {
                    return;
                },
            }
        }
    };
    let alone = QUESTION.lock().await;
    let reached = plugin(&c).await;
    drop(alone);
    let mut plugin = match reached {
        Ok(plugin) => plugin,
        Err(why) => {
            tell(&mut page, over(why)).await;
            return;
        }
    };
    let ours = {
        let mut left = LEFT_OPEN.lock().unwrap();
        let before = left.len();
        left.retain(|id| *id != c.id);
        left.len() < before
    };
    let mut opened = false;
    let (live, why) = match picture {
        true => match live(&c, &mut plugin, &mut opened).await {
            Ok(live) => (Some(live), None),
            Err(why) => (None, Some(why)),
        },
        false => (None, None),
    };
    entry.1.store(false, Ordering::Relaxed);
    // A picture of the menu that nobody took yet holds up the next: better fewer than late ones.
    let (out, mut from_ps3) = mpsc::channel(if menu && live.is_none() { 1 } else { 64 });
    let (state, watched) = watch::channel(PAD_AT_REST);
    let own_pad = live.is_none();
    let pressed = Pressed::default();
    let again = Arc::new(Notify::new());
    let playing = live.map(|(at, device, live)| {
        tokio::spawn(keep_playing(
            at,
            device,
            live,
            watched,
            pressed.clone(),
            again.clone(),
            out.clone(),
        ))
    });
    // While the PS3 sends its picture it takes the controller from there.
    let menu = menu && own_pad;
    log::note(&match &why {
        Some(why) => format!("Play without a picture: {why}"),
        None if menu => "Play with the menu's picture".into(),
        None if own_pad => "Play, control only".into(),
        None => "Play with a picture".into(),
    });
    let to_plugin = plugin.to.clone();
    // It holds the connection open; without the menu nothing more is read from it.
    let plugin = match menu {
        true => Err(tokio::spawn(show_menu(plugin, out.clone()))),
        false => Ok(plugin),
    };
    let mut closing = false;
    let ready = json!({ "type": "ready", "picture": !own_pad || menu, "why": why });
    if tell(&mut page, Message::Text(ready.to_string().into())).await {
        let mut still_here = interval(STILL_HERE);
        loop {
            let changed = tokio::select! {
                () = async { let _ = ends.wait_for(|end| *end).await; } => {
                    closing = true;
                    tell(&mut page, Message::Text(json!({ "type": "closing" }).to_string().into())).await;
                    break;
                }
                got = page.recv() => match got {
                    Some(Ok(Message::Binary(b))) => match PadState::try_from(&b[..]) {
                        Ok(new) => {
                            pressed.lock().unwrap().change(&new);
                            state.send_replace(new) != new
                        }
                        Err(_) => false,
                    },
                    Some(Ok(Message::Text(t))) if t.as_str() == "again" => {
                        again.notify_one();
                        false
                    }
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                    Some(Ok(_)) => false,
                },
                Some(o) = from_ps3.recv() => {
                    let ends = matches!(o, Out::Over(_) | Out::Packet(Packet::Off));
                    let sent = match message(o) {
                        Some(m) => tell(&mut page, m).await,
                        None => true,
                    };
                    if ends || !sent {
                        break;
                    }
                    false
                }
                _ = still_here.tick() => true,
            };
            let now = *state.borrow();
            // Without a picture, the first tick already makes the controller appear on the PS3.
            if own_pad && changed && send_pad(&to_plugin, &now).await.is_err() {
                tell(&mut page, over("The connection to the PS3 broke".into())).await;
                break;
            }
        }
    }
    // A TV launch must wait through the entire shutdown, including the streaming tasks.
    entry.1.store(true, Ordering::Relaxed);
    // The plugin lets go of every button when we hang up.
    drop((state, from_ps3));
    match plugin {
        Ok(plugin) => drop(plugin),
        Err(menu) => {
            menu.abort();
            let _ = menu.await;
        }
    }
    drop(to_plugin); // the last of this connection: the plugin talks to one at a time
    if let Some(playing) = playing {
        let _ = playing.await;
    }
    let opened = opened || ours;
    if closing {
        // A game runs: its Remote Play cannot be closed, and is asked for again after it.
        if opened {
            LEFT_OPEN.lock().unwrap().push(c.id.clone());
        }
    } else if opened {
        close_remote(&c).await;
    }
}

/// As it was before. A new connection: the plugin hangs up when it hears nothing for a while.
async fn close_remote(c: &Console) {
    let _alone = QUESTION.lock().await;
    let closed = match self::plugin(c).await {
        Ok(mut plugin) => plugin.remote("close").await,
        Err(why) => Err(why),
    };
    if let Err(why) = closed {
        log::note(&format!("Remote Play stays open on the PS3: {why}"));
    }
}

#[cfg(test)]
mod button_tests {
    use super::Buttons;

    #[test]
    fn a_quick_press_lasts() {
        let mut b = Buttons::default();
        for _ in 0..10 {
            assert_eq!(b.for_packet(), [0; 3]);
        }
        // Pressed, let go and pressed again between two packets.
        for x in [0x40, 0, 0x20] {
            b.change(&[x, 0, 0, 128, 128, 128, 128]);
        }
        let got: Vec<u8> = (0..12).map(|_| b.for_packet()[0]).collect();
        assert_eq!(got, [0x40, 0x40, 0x40, 0, 0, 0, 0x20, 0x20, 0x20, 0x20, 0x20, 0x20]);
        // Only what is new and may go now is worth a packet of its own.
        assert!(!b.is_due());
        b.change(&[0x20, 0, 0, 255, 128, 128, 128]);
        assert!(!b.is_due());
        b.change(&[0, 0, 0, 128, 128, 128, 128]);
        assert!(b.is_due());
        b.for_packet();
        b.change(&[0x20, 0, 0, 128, 128, 128, 128]);
        assert!(!b.is_due());
        // Far too many: what counts in the end is how it is now.
        for i in 0..200u8 {
            b.change(&[i, 0, 0, 128, 128, 128, 128]);
        }
        let last = (0..200).map(|_| b.for_packet()[0]).last();
        assert_eq!(last, Some(199));
    }
}
