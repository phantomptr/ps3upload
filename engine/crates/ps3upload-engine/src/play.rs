//! Plays the PS3 from this computer, over one WebSocket.
//!
//! The controller is our play plugin on the PS3 (ps3/play). The picture and the sound are the PS3's own
//! Remote Play ([`premo`]), which works only for a device that was paired with the PS3. Without one, the
//! plugin can read the menu's picture out of the video memory: slower, without sound, and not in games.
//!
//! The page sends seven bytes, a [`PadState`], whenever something changes. It gets text, `{"type": ...}`:
//! `ready` once, then `reset` (the picture starts anew, also about every 20 s) or `error` (it is over); and binary: a kind (1
//! picture, 2 a picture that needs no other before it, 3 sound), the PS3's clock (4 bytes), the data; or 4,
//! width and height of the menu's picture (2 bytes each; 0: a game has the screen), 0 or 1 (it has the even or
//! the odd lines of it), and these lines as a JPEG of half that height.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use ps3upload_core::premo::{self, Packet, PadState, Paired, PremoError, Session, PAD_AT_REST};
use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch, Mutex};
use tokio::task::JoinSet;
use tokio::time::{interval, sleep, sleep_until, timeout, Instant, MissedTickBehavior};

use crate::store::Console;
use crate::transfer::{address, connect};
use crate::{helper, log};

const FOLDER: &str = "/dev_hdd0/tmp/ps3upload";
const FILE: &str = "/dev_hdd0/tmp/ps3upload/play.sprx";
/// The plugin is two above the helper: 9142.
const PLUGIN_ABOVE_HELPER: u16 = 2;
const WAIT: Duration = Duration::from_secs(3);
/// The plugin hangs up after a minute without a word.
const STILL_HERE: Duration = Duration::from_secs(10);
/// How often the PS3's Remote Play wants to hear from the controller.
const PAD_EVERY: Duration = Duration::from_millis(16);
/// Some PS3s damage the picture 20 to 45 s into every session. A new one starts clean, and is there in a
/// fraction of a second.
const RENEW: Duration = Duration::from_secs(19);
/// The PS3 also hangs up when a game starts or ends; then it needs a moment.
const COMES_BACK: u32 = 4;
const COMES_BACK_WAIT: Duration = Duration::from_millis(700);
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
        let mut line = String::new();
        match timeout(WAIT, self.from.read_line(&mut line)).await {
            Ok(Ok(n)) if n > 0 => Ok(line.trim().to_string()),
            _ => Err("The PS3 stopped answering".into()),
        }
    }

    async fn send(&self, line: &str) -> std::io::Result<()> {
        self.to.lock().await.write_all(format!("{line}\n").as_bytes()).await
    }

    /// Every other line of the menu: its width and height, then 0 or 1 for the first line, and a JPEG.
    async fn menu(&mut self) -> Result<(u16, u16, Vec<u8>), String> {
        if !std::mem::take(&mut self.asked) {
            self.send("SCREEN").await.map_err(|e| e.to_string())?;
        }
        let line = self.line().await?;
        let words: Vec<&str> = line.split(' ').collect();
        let ["SCREEN", w, h, first @ ("0" | "1")] = words[..] else {
            return Err("The PS3 answered something else than a picture".into());
        };
        let (Ok(w), Ok(h)) = (w.parse::<u16>(), h.parse::<u16>()) else {
            return Err("The PS3 answered something else than a picture".into());
        };
        if w == 0 {
            return Ok((w, h, Vec::new())); // a game has the screen
        }
        // Asked for now, the next one follows without a pause.
        self.send("SCREEN").await.map_err(|e| e.to_string())?;
        self.asked = true;
        let mut data = vec![u8::from(first == "1")];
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

/// A session with everything open.
struct Live {
    /// Counts from here for the PS3: the streams may take seconds more.
    since: Instant,
    session: Session,
    video: premo::Stream,
    audio: premo::Stream,
    pad: premo::Pad,
}

impl Live {
    async fn open(at: SocketAddr, device: &Paired) -> Result<Self, PremoError> {
        let session = Session::open(at, device, "PS3Upload").await?;
        let since = Instant::now();
        let streams = async {
            let (video, audio) = tokio::try_join!(session.video(), session.audio())?;
            Ok::<_, PremoError>((video, audio, session.pad().await?))
        };
        match streams.await {
            Ok((video, audio, pad)) => Ok(Self { since, session, video, audio, pad }),
            Err(e) => {
                session.end().await;
                Err(e)
            }
        }
    }
}

async fn live(c: &Console, plugin: &mut Plugin) -> Result<(SocketAddr, Paired, Live), String> {
    let devices = plugin.paired().await?;
    let mut last = "No device is paired with this PS3 for Remote Play yet, so it does not show its picture here. The controller works".to_string();
    let at = address(&c.host, premo_port(c)).await?;
    for device in devices {
        match Live::open(at, &device).await {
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
        Out::Packet(Packet::Audio { clock, data }) => binary(3, clock, data),
        Out::Menu(w, h, data) => binary(4, u32::from(w) << 16 | u32::from(h), data),
        Out::Packet(Packet::Reset) => text(json!({ "type": "reset" })),
        Out::Packet(Packet::Off) => text(json!({ "type": "error", "text": "The PS3 turns off" })),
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
    loop {
        match stream.next().await {
            Ok(packet) => {
                if to.send(Out::Packet(packet)).await.is_err() {
                    return String::new();
                }
            }
            Err(e) => return e.to_string(),
        }
    }
}

async fn premo_pad(mut pad: premo::Pad, state: watch::Receiver<PadState>) -> String {
    let mut every = interval(PAD_EVERY);
    every.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        every.tick().await;
        let now = *state.borrow();
        if let Err(e) = pad.send(&now).await {
            return e.to_string();
        }
    }
}

/// Plays one session after the other, until `state` has no sender any more or the PS3 does not come back.
async fn keep_playing(
    at: SocketAddr,
    device: Paired,
    mut now: Live,
    state: watch::Receiver<PadState>,
    to: mpsc::Sender<Out>,
) {
    let mut page = state.clone();
    let gone = async { while page.changed().await.is_ok() {} };
    tokio::pin!(gone);
    let mut short = 0;
    loop {
        let start = now.since;
        let mut work = JoinSet::new();
        work.spawn(pump(now.video, to.clone()));
        work.spawn(pump(now.audio, to.clone()));
        work.spawn(premo_pad(now.pad, state.clone()));
        let mut why = tokio::select! {
            () = &mut gone => None,
            () = sleep_until(start + RENEW) => Some(String::new()),
            ended = work.join_next() => Some(ended.and_then(Result::ok).unwrap_or_default()),
        };
        work.shutdown().await;
        now.session.end().await;
        short = if start.elapsed() < TOO_SHORT { short + 1 } else { 0 };
        let mut next = None;
        for turn in 0..COMES_BACK {
            if why.is_none() || short >= COMES_BACK {
                break;
            }
            if turn > 0 || short > 0 {
                sleep(COMES_BACK_WAIT).await;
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
        now = live;
        let _ = to.send(Out::Packet(Packet::Reset)).await;
    }
}

/// Plays until the page goes away or the PS3 does.
pub async fn run(mut page: WebSocket, c: Console, picture: bool, menu: bool) {
    let over = |why: String| message(Out::Over(why)).unwrap();
    let mut plugin = match plugin(&c).await {
        Ok(plugin) => plugin,
        Err(why) => return drop(page.send(over(why)).await),
    };
    let (live, why) = match picture {
        true => match live(&c, &mut plugin).await {
            Ok(live) => (Some(live), None),
            Err(why) => (None, Some(why)),
        },
        false => (None, None),
    };
    // A picture of the menu that nobody took yet holds up the next: better fewer than late ones.
    let (out, mut from_ps3) = mpsc::channel(if menu && live.is_none() { 1 } else { 64 });
    let (state, watched) = watch::channel(PAD_AT_REST);
    let own_pad = live.is_none();
    let playing = live.map(|(at, device, live)| {
        tokio::spawn(keep_playing(at, device, live, watched, out.clone()))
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
    let ready = json!({ "type": "ready", "picture": !own_pad || menu, "why": why });
    if page.send(Message::Text(ready.to_string().into())).await.is_ok() {
        let mut still_here = interval(STILL_HERE);
        loop {
            let changed = tokio::select! {
                got = page.recv() => match got {
                    Some(Ok(Message::Binary(b))) => match PadState::try_from(&b[..]) {
                        Ok(new) => state.send_replace(new) != new,
                        Err(_) => false,
                    },
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                    Some(Ok(_)) => false,
                },
                Some(o) = from_ps3.recv() => {
                    let ends = matches!(o, Out::Over(_) | Out::Packet(Packet::Off));
                    let sent = match message(o) {
                        Some(m) => page.send(m).await.is_ok(),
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
                let _ = page.send(over("The connection to the PS3 broke".into())).await;
                break;
            }
        }
    }
    // The plugin lets go of every button when we hang up.
    drop((state, from_ps3));
    if let Err(menu) = plugin {
        menu.abort();
        let _ = menu.await;
    }
    if let Some(playing) = playing {
        let _ = playing.await;
    }
}
