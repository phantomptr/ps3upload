//! The PS3's own Remote Play, seen from the device that plays: a session over HTTP on port 9293, then
//! one long answer each for picture and sound, and one long request for the controller.
//!
//! Written from the protocol notes of PsOldRemotePlay (https://github.com/Netoaltevir00/PsOldRemotePlay),
//! which found it in the firmware and in the old Open Remote Play program, and from what
//! https://github.com/jamiejones85/ps3-remote-play learned on a real PS3 (facts only, no code):
//! - no session without a search ("SRCH" over UDP) just before it
//! - the good-bye must be signed, or the session stays and the next one is refused
//! - the first requests for picture and sound are often dropped
//! - some PS3s damage the picture 20 to 45 s into every session; a new session starts clean
//!
//! **This client itself was never tried on a PS3.** It needs a device the PS3 knows ([`Paired`]).

use std::io;
use std::net::SocketAddr;
use std::time::Duration;

use aes::cipher::{Block, BlockCipherDecrypt, BlockCipherEncrypt, KeyInit};
use aes::Aes128;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpSocket, TcpStream, UdpSocket};
use tokio::time::{sleep, timeout};

pub const PORT: u16 = 9293;
const WAIT: Duration = Duration::from_secs(10);
/// The picture stands still, but packets keep coming; nothing at all for this long is an end.
const SILENCE: Duration = Duration::from_secs(15);
/// How often a search is sent, and how long each waits for its answer.
const SEARCHES: u32 = 6;
const SEARCH_WAIT: Duration = Duration::from_millis(500);
/// Requests for picture and sound that are dropped are sent again.
const STREAM_TRIES: u32 = 4;
const STREAM_AGAIN: Duration = Duration::from_secs(1);
const MAX_HEADER: u64 = 16 * 1024;
/// How much of its picture the PS3 may send before it hears that something of it arrived. Once a second it sends a whole
/// picture of 80 KB, faster than its own Wi-Fi takes it; what got lost there it sends again only after half a second to
/// two. Seen on a PS3 with Wi-Fi (2026-12-30), stalls of more than 0.3 s: 25 in 106 s with the usual 128 KB, 4 in 19 s with
/// 64 KB, 3 in 107 s with 40 KB; with 24 KB a whole picture takes longer. A cable answers within a millisecond: there this
/// is still far more than the PS3 sends.
const PICTURE_WINDOW: u32 = 40 * 1024;
const MAX_CHUNK: usize = 1 << 20;
const PACKET_HEADER: usize = 32;
/// After this many states of the controller the PS3 answers and wants a new request.
const PAD_BATCH: u32 = 60;
const PAD_SIZE: usize = 128;

const KEY_MASK: [u8; 16] = [
    0xD1, 0xB2, 0x12, 0xEB, 0x73, 0x86, 0x6C, 0x7B, 0x12, 0xA7, 0x5E, 0x0C, 0x04, 0xC6, 0xB8, 0x91,
];
/// What a device calls itself, by the type the PS3 keeps for it, and its mask for the start value. The
/// one for a PSP is certain; the notes are not sure about the others.
const TYPES: [(&str, [u8; 16]); 4] = [
    ("PSP", *b"\x65\x2D\x8C\x90\xDE\x87\x17\xCF\x4F\xB3\xD8\xD3\x01\x79\x6B\x59"),
    ("Phone", *b"\x37\x63\xE5\x4D\x12\xF9\x7B\x73\x62\x3A\xD3\x0D\x10\xC9\x91\x7E"),
    ("PC", *b"\x33\x72\x84\x4C\xA6\x6F\x2E\x2B\x20\xC7\x90\x60\x33\xE8\x29\xC6"),
    ("VITA", *b"\xAF\x74\xB5\x4F\x38\xF8\xAF\xC8\x75\x77\xB2\xD5\x47\x76\x3B\xFD"),
];

#[derive(Debug, Error)]
pub enum PremoError {
    #[error("Remote Play does not answer on the PS3. Start it there: Network > Remote Play ({0})")]
    NotRunning(io::Error),
    #[error("The Remote Play connection broke: {0}")]
    Io(#[from] io::Error),
    #[error("The PS3 stopped answering")]
    Timeout,
    #[error("The PS3 does not know this computer as a Remote Play device")]
    NotPaired,
    #[error(
        "The PS3 still plays with another device. End Remote Play on the PS3 and open it again"
    )]
    Busy,
    #[error("The PS3 refused: {0}")]
    Refused(String),
    #[error("The PS3 sent something PS3Upload does not understand: {0}")]
    Protocol(&'static str),
}

type Result<T> = std::result::Result<T, PremoError>;

/// The PS3's reasons for a 403.
const REASON_BUSY: &str = "80029840";
const REASON_NOT_SEARCHED: &str = "80029841";

/// What the PS3 and a paired device share.
#[derive(Clone, PartialEq, Eq)]
pub struct Paired {
    /// Place in [`TYPES`].
    pub kind: u8,
    pub id: [u8; 16],
    pub key: [u8; 16],
    pub mac: [u8; 6],
}

impl Paired {
    /// From our plugin's line: `DEVICE <slot> <type> <address> <id> <key>`.
    pub fn parse(line: &str) -> Option<Self> {
        let words: Vec<&str> = line.split_whitespace().collect();
        let ["DEVICE", _, kind, mac, id, key] = words[..] else { return None };
        Some(Self { kind: kind.parse().ok()?, mac: unhex(mac)?, id: unhex(id)?, key: unhex(key)? })
    }

    fn platform(&self) -> &'static (&'static str, [u8; 16]) {
        TYPES.get(usize::from(self.kind)).unwrap_or(&TYPES[0])
    }
}

fn unhex<const N: usize>(text: &str) -> Option<[u8; N]> {
    if text.len() != 2 * N || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0; N];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&text[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(out)
}

fn xor(a: &[u8; 16], b: &[u8; 16]) -> [u8; 16] {
    std::array::from_fn(|i| a[i] ^ b[i])
}

#[derive(Clone)]
struct Keys {
    key: [u8; 16],
    iv: [u8; 16],
}

impl Keys {
    fn new(paired: &Paired, nonce: &[u8; 16]) -> Self {
        Self { key: xor(&paired.key, &KEY_MASK), iv: xor(nonce, &paired.platform().1) }
    }

    /// Proves that this device has the key: its address, encrypted.
    fn auth(&self, mac: &[u8; 6]) -> String {
        let mut block = [0u8; 16];
        block[..6].copy_from_slice(mac);
        let mut b: Block<Aes128> = xor(&block, &self.iv).into();
        Aes128::new(&self.key.into()).encrypt_block(&mut b);
        base64(&b)
    }

    /// CBC, starting anew for every packet; a rest shorter than a block is not encrypted.
    fn decrypt(&self, data: &mut [u8]) {
        let aes = Aes128::new(&self.key.into());
        let mut before = self.iv;
        for part in data.as_chunks_mut::<16>().0 {
            let sealed = *part;
            let mut b: Block<Aes128> = sealed.into();
            aes.decrypt_block(&mut b);
            *part = xor(&b.into(), &before);
            before = sealed;
        }
    }
}

const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64(data: &[u8]) -> String {
    let mut out = String::new();
    for part in data.chunks(3) {
        let v = part.iter().fold(0u32, |v, b| v << 8 | u32::from(*b)) << (8 * (3 - part.len()));
        for i in 0..4 {
            let digit = DIGITS[(v >> (18 - 6 * i) & 63) as usize] as char;
            out.push(if i <= part.len() { digit } else { '=' });
        }
    }
    out
}

pub fn unbase64(text: &str) -> Option<Vec<u8>> {
    let (mut out, mut v, mut bits) = (Vec::new(), 0u32, 0);
    for c in text.trim().trim_end_matches('=').bytes() {
        v = v << 6 | DIGITS.iter().position(|d| *d == c)? as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((v >> bits) as u8);
            v &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// An HTTP answer's first line and headers.
struct Answer {
    code: u16,
    headers: Vec<(String, String)>,
}

impl Answer {
    async fn read(stream: &mut (impl AsyncBufReadExt + Unpin)) -> Result<Self> {
        let mut limited = stream.take(MAX_HEADER);
        let mut lines = Vec::new();
        loop {
            let mut line = String::new();
            if limited.read_line(&mut line).await? == 0 {
                return Err(PremoError::Io(io::ErrorKind::UnexpectedEof.into()));
            }
            let line = line.trim_end();
            if line.is_empty() {
                break;
            }
            lines.push(line.to_string());
        }
        let first = lines.first().ok_or(PremoError::Protocol("an empty answer"))?;
        let code = first.split(' ').nth(1).and_then(|c| c.parse().ok());
        let pair = |l: &String| {
            let (name, value) = l.split_once(':')?;
            Some((name.trim().to_ascii_lowercase(), value.trim().to_string()))
        };
        Ok(Self {
            code: code.ok_or(PremoError::Protocol("not an HTTP answer"))?,
            headers: lines[1..].iter().filter_map(pair).collect(),
        })
    }

    fn get(&self, name: &str) -> Option<&str> {
        let name = name.to_ascii_lowercase();
        self.headers.iter().find(|(n, _)| *n == name).map(|(_, v)| v.as_str())
    }

    fn ok(self) -> Result<Self> {
        let reason = self.get("PREMO-Application-Reason").unwrap_or_default();
        match self.code {
            200 => Ok(self),
            403 if reason.eq_ignore_ascii_case(REASON_BUSY) => Err(PremoError::Busy),
            403 if !reason.eq_ignore_ascii_case(REASON_NOT_SEARCHED) => Err(PremoError::NotPaired),
            code => Err(PremoError::Refused(format!("{code} {reason}").trim().into())),
        }
    }
}

#[derive(Clone)]
pub struct Session {
    at: SocketAddr,
    id: String,
    keys: Keys,
    auth: String,
    /// The good-bye has a signature of its own.
    end_auth: String,
    /// So has the wish for a better picture.
    rate_auth: String,
    pub video_codec: String,
    pub audio_codec: String,
    pub resolution: String,
    /// What a decoder must know before the first MPEG-4 picture, when the PS3 says it only here (games).
    config: Vec<u8>,
    /// `VSH` for the menu, `GAME`, `PS1`.
    pub mode: String,
}

async fn request(at: SocketAddr, head: &str) -> Result<(BufReader<TcpStream>, Answer)> {
    request_within(at, head, None).await
}

/// `window`: the most that may be on its way here at once. Only a new connection can be told.
async fn request_within(
    at: SocketAddr,
    head: &str,
    window: Option<u32>,
) -> Result<(BufReader<TcpStream>, Answer)> {
    timeout(WAIT, async {
        let socket = if at.is_ipv4() { TcpSocket::new_v4()? } else { TcpSocket::new_v6()? };
        if let Some(window) = window {
            // Refused, it only is as it was.
            let _ = socket.set_recv_buffer_size(window);
        }
        let mut stream = socket.connect(at).await.map_err(PremoError::NotRunning)?;
        stream.set_nodelay(true)?;
        stream.write_all(head.as_bytes()).await?;
        let mut stream = BufReader::new(stream);
        let answer = Answer::read(&mut stream).await?;
        Ok((stream, answer))
    })
    .await
    .map_err(|_| PremoError::Timeout)?
}

/// Changes the key for the signature of the good-bye.
const END_MARK: [u8; 4] = [b's', b'e', b's', 0x84];
/// The same for a change of the bitrate.
const RATE_MARK: [u8; 4] = [b'c', b'h', b'a', 0x7F];
/// Bits per second: the most that devices ask for.
const BEST_RATE: u32 = 1_024_000;

/// What we would like to have. The PS3 does not offer it (it names 480x272 as the largest), but a device that knows this
/// kind of MPEG-4 gets up to 864x480 and 2.5 Mbit/s, and all of the TV's picture: of the others it cuts off a twentieth at
/// each side. It draws 720x480 while it plays, and anything else is that, pulled out of shape and less sharp. Seen on a PS3 (2026-12-27); in games it takes the kind and the size that it has for them.
const WISHES: &str =
    "PREMO-Video-Codec-Ability: M4HD,AVC/MP,AVC/CAVLC,M4V\r\nPREMO-Video-Resolution: 720x480\r\n\
     PREMO-Video-Bitrate: 2500000\r\nPREMO-Video-Framerate: 30\r\n";
const LARGE: &str = "M4HD";

const AGENT: &str = "User-Agent: premo/1.0.0 libhttp/1.0.0\r\n";

/// Looks for Remote Play as a device does. The PS3 lets nobody in that did not. Whether it answered does
/// not matter here: the session shows what is wrong.
async fn search(at: SocketAddr) -> io::Result<()> {
    let any: SocketAddr =
        if at.is_ipv4() { ([0, 0, 0, 0], 0).into() } else { ([0u16; 8], 0).into() };
    let socket = UdpSocket::bind(any).await?;
    socket.connect(at).await?;
    let mut answer = [0; 1024];
    for _ in 0..SEARCHES {
        socket.send(b"SRCH").await?;
        // An error: nothing listens there.
        if let Ok(got) = timeout(SEARCH_WAIT, socket.recv(&mut answer)).await {
            if answer[..got?].starts_with(b"RESP") {
                break;
            }
        }
    }
    Ok(())
}

impl Session {
    pub async fn open(at: SocketAddr, paired: &Paired, name: &str) -> Result<Self> {
        match Self::ask(at, paired, name, WISHES).await {
            // Another system software may not like them, and its reason does not say so.
            Err(PremoError::NotPaired) => Self::ask(at, paired, name, "").await,
            other => other,
        }
    }

    async fn ask(at: SocketAddr, paired: &Paired, name: &str, wishes: &str) -> Result<Self> {
        let _ = search(at).await;
        let head = format!(
            "GET /sce/premo/session HTTP/1.1\r\nHost: {at}\r\n{AGENT}PREMO-PSPID: {}\r\n\
             PREMO-Version: 0.3\r\nPREMO-Mode: PREMO\r\nPREMO-Platform-Info: {}\r\nPREMO-Pad-Info: PSP-Pad\r\n\
             PREMO-UserName: {}\r\nPREMO-Trans: capable\r\n{wishes}Connection: close\r\n\r\n",
            base64(&paired.id),
            paired.platform().0,
            base64(name.as_bytes()),
        );
        let answer = request(at, &head).await?.1.ok()?;
        let text = |name: &str, or: &str| answer.get(name).unwrap_or(or).to_string();
        let nonce = answer.get("PREMO-Nonce").and_then(unbase64).and_then(|n| n.try_into().ok());
        let nonce = nonce.ok_or(PremoError::Protocol("no start value for the keys"))?;
        let id = text("SessionID", "");
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(PremoError::Protocol("no session number"));
        }
        let keys = Keys::new(paired, &nonce);
        let marked = |mark: [u8; 4]| {
            let mut other = paired.clone();
            (0..4).for_each(|i| other.key[i] ^= mark[i]);
            Keys::new(&other, &nonce).auth(&paired.mac)
        };
        Ok(Self {
            at,
            id,
            auth: keys.auth(&paired.mac),
            end_auth: marked(END_MARK),
            rate_auth: marked(RATE_MARK),
            keys,
            video_codec: text("PREMO-Video-Codec", "AVC"),
            audio_codec: text("PREMO-Audio-Codec", "M4A"),
            resolution: text("PREMO-Video-Resolution", "480x272"),
            config: video_config(&text("PREMO-Video-Config", "")),
            mode: text("PREMO-Exec-Mode", ""),
        })
    }

    /// Whether it sends MPEG-4: the large pictures of the menu, and those of some games.
    pub fn is_large(&self) -> bool {
        self.video_codec == LARGE || self.video_codec == "M4V"
    }

    async fn stream(&self, what: &str, more: &str, window: Option<u32>) -> Result<Stream> {
        let head = format!(
            "GET /sce/premo/session/{what} HTTP/1.1\r\nHost: {}\r\n{AGENT}Accept: */*;q=0.01\r\n{more}\
             PREMO-Auth: {}\r\nSessionID: {}\r\nConnection: Keep-Alive\r\n\r\n",
            self.at, self.auth, self.id
        );
        for turn in 1.. {
            match request_within(self.at, &head, window).await {
                Ok((stream, answer)) => {
                    answer.ok()?;
                    return Ok(Stream {
                        stream,
                        keys: self.keys.clone(),
                        config: self.config.clone(),
                    });
                }
                Err(e) if turn == STREAM_TRIES => return Err(e),
                Err(_) => sleep(STREAM_AGAIN).await,
            }
        }
        unreachable!()
    }

    pub async fn video(&self) -> Result<Stream> {
        let more = format!(
            "PREMO-Video-Codec: {}\r\nPREMO-Video-Resolution: {}\r\n",
            self.video_codec, self.resolution
        );
        self.stream("video", &more, Some(PICTURE_WINDOW)).await
    }

    pub async fn audio(&self) -> Result<Stream> {
        let more =
            format!("PREMO-Audio-Codec: {}\r\nPREMO-Audio-Bitrate: 128000\r\n", self.audio_codec);
        self.stream("audio", &more, None).await
    }

    pub async fn pad(&self) -> Result<Pad> {
        let head = format!(
            "POST /sce/premo/session/pad HTTP/1.1\r\n{AGENT}Host: {}\r\nPREMO-Pad-Index: 1\r\n\
             SessionID: {}\r\nConnection: Keep-Alive\r\nContent-Length: {}\r\n\r\n",
            self.at,
            self.id,
            PAD_BATCH as usize * PAD_SIZE
        );
        let start = tokio::time::Instant::now();
        let stream = Pad::connect(self.at).await?;
        Ok(Pad { at: self.at, stream, head, sent: 0, events: 0, ticks: 0, last: [0; 7], start })
    }

    /// Asks for the best small picture the PS3 makes: it offers 128 to 1024 kbit/s and starts with 512. Seen on a PS3
    /// (2026-12-26): up to a quarter more for each picture of the menu. The large one has its rate already.
    pub async fn best_rate(&self) -> Result<()> {
        if self.is_large() {
            return Ok(());
        }
        let head = format!(
            "GET /sce/premo/session/ctrl HTTP/1.1\r\nHost: {}\r\n{AGENT}Mode: change-bitrate\r\n\
             Bitrate: {BEST_RATE}\r\nMax-Bitrate: {BEST_RATE}\r\nPREMO-Auth: {}\r\nSessionID: {}\r\n\
             Connection: close\r\n\r\n",
            self.at, self.rate_auth, self.id
        );
        for turn in 1.. {
            match request(self.at, &head).await {
                Ok((_, answer)) => return answer.ok().map(|_| ()),
                Err(e) if turn == STREAM_TRIES => return Err(e),
                Err(_) => sleep(STREAM_AGAIN).await,
            }
        }
        unreachable!()
    }

    /// Says good-bye, so that the PS3 is free for the next one.
    pub async fn end(&self) {
        self.good_bye().say().await;
    }

    pub fn good_bye(&self) -> GoodBye {
        GoodBye { at: self.at, id: self.id.clone(), auth: self.end_auth.clone() }
    }
}

/// All it takes to end one session, also after a restart of the program that played. It opens nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GoodBye {
    pub at: SocketAddr,
    id: String,
    auth: String,
}

impl GoodBye {
    pub async fn say(&self) {
        // It may come from a file: nothing in it may become a line of its own.
        if !self.id.bytes().chain(self.auth.bytes()).all(|b| b.is_ascii_graphic()) {
            return;
        }
        let head = format!(
            "GET /sce/premo/session/ctrl HTTP/1.1\r\nHost: {}\r\n{AGENT}Mode: session-term\r\n\
             PREMO-Auth: {}\r\nSessionID: {}\r\nConnection: close\r\n\r\n",
            self.at, self.auth, self.id
        );
        let _ = timeout(Duration::from_secs(2), request(self.at, &head)).await;
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Packet {
    /// H.264 with start codes. `whole`: a picture that needs no other one before it.
    Video { clock: u32, whole: bool, data: Vec<u8> },
    /// MPEG-4 part 2 (ISO/IEC 14496-2), one picture: the large ones, and from some old games.
    Mpeg4 { clock: u32, whole: bool, data: Vec<u8> },
    /// AAC, one frame.
    Audio { clock: u32, data: Vec<u8> },
    /// ATRAC3, from some games.
    Atrac3 { clock: u32, data: Vec<u8> },
    /// Start decoding anew, with the next whole picture.
    Reset,
    /// The PS3 turns off.
    Off,
    /// A kind this does not know.
    Other(u8),
}

pub struct Stream {
    stream: BufReader<TcpStream>,
    keys: Keys,
    /// For pictures that come without any settings. Empty once the PS3 sent its own among them.
    config: Vec<u8>,
}

impl Stream {
    pub async fn next(&mut self) -> Result<Packet> {
        timeout(SILENCE, async {
            let mut chunk = self.chunk().await?;
            if chunk.len() < PACKET_HEADER || chunk[0] != 0x80 {
                return Err(PremoError::Protocol("a packet without its start"));
            }
            let length = usize::from(u16::from_be_bytes([chunk[16], chunk[17]]));
            let mut data = chunk.split_off(PACKET_HEADER);
            data.truncate(true_length(length, data.len()));
            Ok(match open_packet(&chunk, data, &self.keys) {
                Packet::Mpeg4 { clock, whole: true, data } => Packet::Mpeg4 {
                    clock,
                    whole: true,
                    data: with_settings(&mut self.config, data),
                },
                other => other,
            })
        })
        .await
        .map_err(|_| PremoError::Timeout)?
    }

    /// One piece of a chunked answer. The PS3 leaves out the line end after some.
    async fn chunk(&mut self) -> Result<Vec<u8>> {
        let mut size = 0usize;
        let mut digits = 0;
        loop {
            let b = self.stream.read_u8().await?;
            match (b as char).to_digit(16) {
                Some(d) => {
                    size = size << 4 | d as usize;
                    digits += 1;
                }
                None if b == b'\n' && digits > 0 => break,
                None if b == b'\r' || b == b'\n' => {}
                None => return Err(PremoError::Protocol("a piece without its size")),
            }
            if size > MAX_CHUNK {
                return Err(PremoError::Protocol("an impossible size"));
            }
        }
        if size == 0 {
            return Err(PremoError::Io(io::ErrorKind::UnexpectedEof.into()));
        }
        let mut data = vec![0; size];
        self.stream.read_exact(&mut data).await?;
        Ok(data)
    }
}

fn has_start_code(data: &[u8]) -> bool {
    data.starts_with(&[0, 0, 1]) || data.starts_with(&[0, 0, 0, 1])
}

/// Whether H.264 data has a picture that stands on its own (NAL type 5), or the settings for one (7).
fn is_whole(data: &[u8]) -> bool {
    data.windows(4).any(|w| w[..3] == [0, 0, 1] && matches!(w[3] & 31, 5 | 7))
}

/// The same for MPEG-4: a picture (0xB6) of the first kind.
fn is_whole_mpeg4(data: &[u8]) -> bool {
    data.windows(5).any(|w| w[..4] == [0, 0, 1, 0xB6] && w[4] >> 6 == 0)
}

/// How much of `came` is data; the rest only fills it up. The PS3 has two bytes for `said`, and begins at 0 again for
/// pictures of 64 KB and more: seen in a game (2026-12-28), where a picture with much in it has 80 KB.
fn true_length(said: usize, came: usize) -> usize {
    match came.checked_sub(said) {
        Some(rest) if said > 0 => said + (rest & !0xFFFF),
        _ => came,
    }
}

/// Whether MPEG-4 data has the settings for its pictures (a video object layer, 0x20 to 0x2F).
fn has_settings(data: &[u8]) -> bool {
    data.windows(4).any(|w| w[..3] == [0, 0, 1] && w[3] >> 4 == 2)
}

/// A whole picture with the settings it needs. In the menu the first one brings its own, which count for all after it, and
/// the ones in the PS3's answer are for a picture of another size: put before the second one, they made everything
/// after it unreadable, and the picture stood still from the first second on (seen 2026-12-30).
fn with_settings(config: &mut Vec<u8>, data: Vec<u8>) -> Vec<u8> {
    if has_settings(&data) {
        config.clear();
    }
    if config.is_empty() {
        data
    } else {
        [&config[..], &data].concat()
    }
}

/// The settings out of the PS3's answer. How it writes them was not seen yet: hexadecimal or base64, and only what
/// really is such data counts.
fn video_config(text: &str) -> Vec<u8> {
    let hex =
        (text.len().is_multiple_of(2) && text.bytes().all(|b| b.is_ascii_hexdigit())).then(|| {
            text.as_bytes()
                .chunks(2)
                .filter_map(|two| u8::from_str_radix(std::str::from_utf8(two).ok()?, 16).ok())
                .collect::<Vec<u8>>()
        });
    [hex, unbase64(text)].into_iter().flatten().find(|d| has_settings(d)).unwrap_or_default()
}

fn open_packet(head: &[u8], mut data: Vec<u8>, keys: &Keys) -> Packet {
    let clock = u32::from_be_bytes(head[4..8].try_into().unwrap());
    match head[1] {
        kind @ (0xFF | 0xFE | 0xFB | 0xFA) => {
            // The notes disagree on the flag for encrypted ones; the data shows it by itself.
            if !has_start_code(&data) {
                keys.decrypt(&mut data);
            }
            if kind < 0xFE && has_start_code(&data) {
                Packet::Mpeg4 { clock, whole: is_whole_mpeg4(&data), data }
            } else if has_start_code(&data) {
                Packet::Video { clock, whole: is_whole(&data), data }
            } else {
                Packet::Reset
            }
        }
        kind @ (0x80 | 0xFC) => {
            if head[26] != 0 || head[27] != 0 {
                keys.decrypt(&mut data);
            }
            match kind {
                0x80 => Packet::Audio { clock, data },
                _ => Packet::Atrac3 { clock, data },
            }
        }
        0xFD => Packet::Reset,
        0x81 => Packet::Off,
        other => Packet::Other(other),
    }
}

/// The state of a controller: two bytes of buttons as the PS3 counts them, the PS button, then the
/// sticks: left x, left y, right x, right y, each 0 to 255 with 128 in the middle.
pub type PadState = [u8; 7];
pub const PAD_AT_REST: PadState = [0, 0, 0, 0x80, 0x80, 0x80, 0x80];

pub struct Pad {
    at: SocketAddr,
    stream: TcpStream,
    head: String,
    sent: u32,
    events: u32,
    /// The time in the last packet: each has a later one, also two that go right after each other.
    ticks: u32,
    last: PadState,
    start: tokio::time::Instant,
}

impl Pad {
    async fn connect(at: SocketAddr) -> Result<TcpStream> {
        let connect = timeout(WAIT, TcpStream::connect(at)).await;
        let stream = connect.map_err(|_| PremoError::Timeout)??;
        stream.set_nodelay(true)?;
        Ok(stream)
    }

    /// Sends the state now; to be called some 30 to 60 times a second, changed or not. The PS3 hangs up
    /// here now and then while the picture goes on, so a broken connection is made once more.
    pub async fn send(&mut self, state: &PadState) -> Result<()> {
        // A press of the PS button is one packet of its own; then it counts as let go.
        let home = state[2] != 0 && self.last[2] == 0;
        if *state != self.last {
            (self.last, self.events) = (*state, self.events.wrapping_add(1));
        }
        let ticks = (self.start.elapsed().as_millis() / 16) as u32;
        self.ticks = ticks.max(self.ticks.wrapping_add(1));
        let packet = if home { home_packet() } else { pad_packet(state, self.ticks, self.events) };
        if self.put(&packet).await.is_ok() {
            return Ok(());
        }
        self.stream = Self::connect(self.at).await?;
        self.sent = 0;
        self.put(&packet).await
    }

    async fn put(&mut self, packet: &[u8]) -> Result<()> {
        timeout(WAIT, async {
            if self.sent.is_multiple_of(PAD_BATCH) {
                if self.sent > 0 {
                    // Its head and what it says it has, however long.
                    let mut answer = BufReader::new(&mut self.stream);
                    let length = Answer::read(&mut answer).await?;
                    let length = length.get("Content-Length").and_then(|l| l.parse().ok());
                    let mut body = answer.take(length.unwrap_or(0));
                    tokio::io::copy(&mut body, &mut tokio::io::sink()).await?;
                }
                self.stream.write_all(self.head.as_bytes()).await?;
            }
            self.stream.write_all(packet).await?;
            self.sent = self.sent.wrapping_add(1);
            Ok(())
        })
        .await
        .map_err(|_| PremoError::Timeout)?
    }
}

fn pad_packet(state: &PadState, ticks: u32, event: u32) -> [u8; PAD_SIZE] {
    let mut b = [0u8; PAD_SIZE];
    let [first, second, _, lx, ly, rx, ry] = *state;
    (b[3], b[5], b[7]) = (0x74, first, second);
    (b[9], b[11], b[13], b[15]) = (rx, ry, lx, ly);
    [0x28, 0x2A, 0x2C, 0x2E].iter().for_each(|at| b[*at] = 2);
    b[0x40..0x44].copy_from_slice(&ticks.to_be_bytes());
    b[0x48..0x4C].copy_from_slice(&event.to_be_bytes());
    b[0x51] = 1;
    b
}

/// The PS button, as a PSP sends it: nothing else is pressed, and it has no time and no number.
fn home_packet() -> [u8; PAD_SIZE] {
    let mut b = [0u8; PAD_SIZE];
    (b[1], b[3], b[0x51]) = (1, 0x74, 1);
    [9, 11, 13, 15].iter().for_each(|at| b[*at] = 0x80);
    b
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};
    use std::sync::Arc;

    use super::*;

    #[test]
    fn pictures_larger_than_their_number() {
        assert_eq!(true_length(1000, 1008), 1000);
        assert_eq!(true_length(65_530, 65_536), 65_530);
        assert_eq!(true_length(15_241, 80_784), 80_777);
        assert_eq!(true_length(2812, 2 * 65_536 + 2816), 2 * 65_536 + 2812);
        assert_eq!(true_length(0, 70_000), 70_000);
        assert_eq!(true_length(20, 10), 10);
    }

    #[test]
    fn settings_are_only_added_where_the_ps3_sends_none() {
        let (own, answer) = ([0, 0, 1, 0x20, 1], vec![0, 0, 1, 0x20, 2]);
        let picture = vec![0, 0, 1, 0xB6, 0x10];
        // The menu: the first whole picture has them, the others do not.
        let mut config = answer.clone();
        let first = [&own[..], &picture].concat();
        assert_eq!(with_settings(&mut config, first.clone()), first);
        assert_eq!(with_settings(&mut config, picture.clone()), picture);
        // Some games: never.
        let mut config = answer.clone();
        for _ in 0..2 {
            let both = [&answer[..], &picture].concat();
            assert_eq!(with_settings(&mut config, picture.clone()), both);
        }
    }

    #[test]
    fn the_settings_of_a_games_pictures() {
        let settings = [0, 0, 1, 0x20, 8, 9];
        assert_eq!(video_config("000001200809"), settings);
        assert_eq!(video_config(&base64(&settings)), settings);
        assert!(video_config("").is_empty() && video_config("none").is_empty());
        let keys = Keys::new(&Paired { id: [1; 16], key: [2; 16], mac: [3; 6], kind: 0 }, &[4; 16]);
        let mut head = [0; PACKET_HEADER];
        head[1] = 0xFB;
        let picture = vec![0, 0, 1, 0xB6, 0x10, 7];
        assert_eq!(
            open_packet(&head, picture.clone(), &keys),
            Packet::Mpeg4 { clock: 0, whole: true, data: picture }
        );
        // Their sound, encrypted like the other.
        (head[1], head[27]) = (0xFC, 1);
        let mut sealed = vec![0xA3; 384];
        encrypt(&keys, &mut sealed);
        let sound = Packet::Atrac3 { clock: 0, data: vec![0xA3; 384] };
        assert_eq!(open_packet(&head, sealed, &keys), sound);
    }

    use tokio::net::TcpListener;

    const PAIRED: Paired = Paired {
        kind: 0,
        id: *b"0123456789abcdef",
        key: *b"a shared secret!",
        mac: [2, 0, 0, 1, 2, 3],
    };

    fn encrypt(keys: &Keys, data: &mut [u8]) {
        let aes = Aes128::new(&keys.key.into());
        let mut before = keys.iv;
        for part in data.as_chunks_mut::<16>().0 {
            let mut b: Block<Aes128> = xor(part, &before).into();
            aes.encrypt_block(&mut b);
            *part = b.into();
            before = *part;
        }
    }

    fn packet(kind: u8, flag: u8, data: &[u8]) -> Vec<u8> {
        let mut p = vec![0x80, kind, 0, 1, 0, 0, 0x10, 0];
        p.resize(32, 0);
        p[16..18].copy_from_slice(&(data.len() as u16).to_be_bytes());
        p[27] = flag;
        p.extend_from_slice(data);
        [format!("{:06x}\r\n", p.len()).as_bytes(), &p, b"\r\n"].concat()
    }

    #[derive(Default)]
    struct Seen {
        searched: AtomicBool,
        videos: AtomicU32,
        rates: AtomicU32,
        /// It has the large picture.
        large: AtomicBool,
        /// It wants nothing to do with a wish.
        old: AtomicBool,
        ended: AtomicBool,
    }

    async fn start() -> (SocketAddr, Arc<Seen>) {
        loop {
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let at = l.local_addr().unwrap();
            let Ok(udp) = UdpSocket::bind(at).await else { continue };
            let seen = Arc::new(Seen::default());
            tokio::spawn(pretend_ps3(l, seen.clone()));
            let known = seen.clone();
            tokio::spawn(async move {
                let mut b = [0; 64];
                loop {
                    let (n, from) = udp.recv_from(&mut b).await.unwrap();
                    assert_eq!(&b[..n], b"SRCH");
                    known.searched.store(true, SeqCst);
                    udp.send_to(&[&b"RESP"[..], &[0; 140]].concat(), from).await.unwrap();
                }
            });
            return (at, seen);
        }
    }

    /// A PS3 as the notes describe it.
    async fn pretend_ps3(listener: TcpListener, seen: Arc<Seen>) {
        let nonce = *b"a fresh start...";
        let keys = Keys::new(&PAIRED, &nonce);
        let good_bye = Paired { key: *b"\x12E\0\xecared secret!", ..PAIRED };
        let good_bye = Keys::new(&good_bye, &nonce).auth(&PAIRED.mac);
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let (keys, seen, good_bye) = (keys.clone(), seen.clone(), good_bye.clone());
            tokio::spawn(async move {
                let mut s = BufReader::new(stream);
                let mut head = String::new();
                while !head.ends_with("\r\n\r\n") {
                    s.read_line(&mut head).await.unwrap();
                }
                let known = head.contains(&base64(&PAIRED.id));
                let proven = head.contains(&format!("PREMO-Auth: {}\r\n", keys.auth(&PAIRED.mac)));
                let path = head.split(' ').nth(1).unwrap().to_string();
                match path.as_str() {
                    "/sce/premo/session" if !seen.searched.swap(false, SeqCst) => {
                        let no =
                            "HTTP/1.1 403 Forbidden\r\nPREMO-Application-Reason: 80029841\r\n\r\n";
                        s.write_all(no.as_bytes()).await.unwrap();
                    }
                    "/sce/premo/session/ctrl" if head.contains("Mode: change-bitrate\r\n") => {
                        let rate = Paired { key: *b"\x02H\x12\x17ared secret!", ..PAIRED };
                        let signed = head.contains(&Keys::new(&rate, &nonce).auth(&PAIRED.mac));
                        assert!(signed && head.contains("\r\nBitrate: 1024000\r\n"));
                        // The first one is dropped, like the others.
                        if seen.rates.fetch_add(1, SeqCst) > 0 {
                            s.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
                        }
                    }
                    "/sce/premo/session/ctrl" if head.contains(&good_bye) => {
                        seen.ended.store(true, SeqCst);
                        s.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
                    }
                    // The first one is dropped.
                    "/sce/premo/session/video"
                        if proven && seen.videos.fetch_add(1, SeqCst) == 0 => {}
                    "/sce/premo/session" if seen.old.load(SeqCst) && head.contains("M4HD") => {
                        let no =
                            "HTTP/1.1 403 Forbidden\r\nPREMO-Application-Reason: 80029820\r\n\r\n";
                        s.write_all(no.as_bytes()).await.unwrap();
                    }
                    "/sce/premo/session" if known => {
                        let wished = "PREMO-Video-Resolution: 720x480\r\n";
                        assert!(seen.old.load(SeqCst) || head.contains(wished));
                        let large = match seen.large.load(SeqCst) {
                            true => format!("PREMO-Video-Codec: M4HD\r\n{wished}"),
                            false => String::new(),
                        };
                        let ok = format!("HTTP/1.1 200 OK\r\nSessionID: 0123\r\nPREMO-Nonce: {}\r\nPREMO-Exec-Mode: VSH\r\n{large}\r\n", base64(&nonce));
                        s.write_all(ok.as_bytes()).await.unwrap();
                    }
                    "/sce/premo/session/video" if proven && seen.large.load(SeqCst) => {
                        assert!(head.contains("PREMO-Video-Codec: M4HD\r\n"));
                        let mut whole = [&[0, 0, 1, 0xB6, 0x10][..], &[9; 59]].concat();
                        encrypt(&keys, &mut whole);
                        s.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
                        s.write_all(&packet(0xFA, 0, &whole)).await.unwrap();
                        s.write_all(&packet(0xFA, 0, &[0, 0, 1, 0xB6, 0x50, 7])).await.unwrap();
                    }
                    "/sce/premo/session/video" if proven => {
                        let mut first = [&[0, 0, 0, 1, 0x67][..], &[9; 60]].concat();
                        encrypt(&keys, &mut first);
                        let clear = [0, 0, 0, 1, 0x41, 5];
                        s.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
                            .await
                            .unwrap();
                        for p in [
                            packet(0xFF, 0, &first),
                            packet(0xFE, 0, &clear),
                            packet(0xFD, 0, b""),
                            packet(0xF9, 0, b"x"),
                            packet(0x81, 0, b""),
                        ] {
                            for piece in p.chunks(7) {
                                s.write_all(piece).await.unwrap();
                                s.flush().await.unwrap();
                            }
                        }
                    }
                    "/sce/premo/session/audio" if proven => {
                        let mut sealed = vec![3; 40];
                        encrypt(&keys, &mut sealed);
                        s.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
                        s.write_all(&packet(0x80, 1, &sealed)).await.unwrap();
                        s.write_all(&packet(0x80, 0, &[4; 9])).await.unwrap();
                    }
                    "/sce/premo/session/pad" => {
                        for round in 0..3 {
                            if round > 0 {
                                let mut again = String::new();
                                while !again.ends_with("\r\n\r\n") {
                                    s.read_line(&mut again).await.unwrap();
                                }
                                assert_eq!(again, head);
                            }
                            for _ in 0..60 {
                                let mut p = [0; 128];
                                s.read_exact(&mut p).await.unwrap();
                                assert_eq!((p[3], p[7], p[13], p[0x51]), (0x74, 0x40, 0x10, 1));
                            }
                            if round == 1 {
                                return; // it hangs up, and gets a new connection
                            }
                            s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc")
                                .await
                                .unwrap();
                        }
                    }
                    _ => s.write_all(b"HTTP/1.1 403 Forbidden\r\n\r\n").await.unwrap(),
                }
            });
        }
    }

    #[tokio::test]
    async fn plays() {
        let (at, seen) = start().await;
        let s = Session::open(at, &PAIRED, "Mac").await.unwrap();
        assert_eq!((s.mode.as_str(), s.resolution.as_str()), ("VSH", "480x272"));

        let mut video = s.video().await.unwrap();
        s.best_rate().await.unwrap();
        let first = [&[0, 0, 0, 1, 0x67][..], &[9; 60]].concat();
        assert_eq!(
            video.next().await.unwrap(),
            Packet::Video { clock: 0x1000, whole: true, data: first }
        );
        let next = Packet::Video { clock: 0x1000, whole: false, data: vec![0, 0, 0, 1, 0x41, 5] };
        assert_eq!(video.next().await.unwrap(), next);
        for expected in [Packet::Reset, Packet::Other(0xF9), Packet::Off] {
            assert_eq!(video.next().await.unwrap(), expected);
        }
        assert!(video.next().await.is_err());

        let mut audio = s.audio().await.unwrap();
        assert_eq!(audio.next().await.unwrap(), Packet::Audio { clock: 0x1000, data: vec![3; 40] });
        assert_eq!(audio.next().await.unwrap(), Packet::Audio { clock: 0x1000, data: vec![4; 9] });

        let mut pad = s.pad().await.unwrap();
        for _ in 0..150 {
            pad.send(&[0, 0x40, 0, 0x10, 0x80, 0x80, 0x80]).await.unwrap();
        }
        s.end().await;
        assert!(seen.ended.load(SeqCst));
    }

    #[tokio::test]
    async fn the_large_picture() {
        let (at, seen) = start().await;
        seen.large.store(true, SeqCst);
        let s = Session::open(at, &PAIRED, "Mac").await.unwrap();
        assert_eq!((s.video_codec.as_str(), s.resolution.as_str()), ("M4HD", "720x480"));
        s.best_rate().await.unwrap();
        assert_eq!(seen.rates.load(SeqCst), 0); // it would only make it worse
        let mut video = s.video().await.unwrap();
        let whole = [&[0, 0, 1, 0xB6, 0x10][..], &[9; 59]].concat();
        let part = vec![0, 0, 1, 0xB6, 0x50, 7];
        for (whole, data) in [(true, whole), (false, part)] {
            assert_eq!(video.next().await.unwrap(), Packet::Mpeg4 { clock: 0x1000, whole, data });
        }
    }

    #[tokio::test]
    async fn without_wishes_when_they_are_refused() {
        let (at, seen) = start().await;
        seen.old.store(true, SeqCst);
        let s = Session::open(at, &PAIRED, "Mac").await.unwrap();
        assert_eq!((s.video_codec.as_str(), s.resolution.as_str()), ("AVC", "480x272"));
    }

    #[tokio::test]
    async fn a_stranger_is_refused() {
        let (at, _) = start().await;
        let other = Paired { id: [0; 16], ..PAIRED };
        assert!(matches!(Session::open(at, &other, "x").await, Err(PremoError::NotPaired)));
        // The right name with the wrong key gets a session, but no picture.
        let other = Paired { key: [0; 16], ..PAIRED };
        let s = Session::open(at, &other, "x").await.unwrap();
        assert!(matches!(s.video().await, Err(PremoError::NotPaired)));
    }

    #[test]
    fn the_ps_button_is_a_packet_of_its_own() {
        let b = home_packet();
        assert_eq!((b[1], b[3], b[9], b[15], b[0x51], b[0x28]), (1, 0x74, 0x80, 0x80, 1, 0));
        assert_eq!(pad_packet(&[0, 0, 1, 1, 2, 3, 4], 5, 6)[1], 0);
    }

    #[test]
    fn reads_the_plugins_line() {
        let (mac, id, key) = ("020000010203", "30".repeat(16), "61".repeat(16));
        let p = Paired::parse(&format!("DEVICE 1 3 {mac} {id} {key}")).unwrap();
        assert_eq!(
            (p.platform().0, p.mac, p.id, p.key),
            ("VITA", [2, 0, 0, 1, 2, 3], [0x30; 16], [0x61; 16])
        );
        for bad in [
            "END",
            "DEVICE 1 0 02 03 04",
            &format!("DEVICE 1 x {mac} {id} {key}"),
            &format!("DEVICE 1 0 é{mac} {id} {key}"),
        ] {
            assert!(Paired::parse(bad).is_none());
        }
    }

    #[test]
    fn base64_both_ways() {
        for (raw, text) in
            [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foob", "Zm9vYg==")]
        {
            assert_eq!(base64(raw.as_bytes()), text);
            assert_eq!(unbase64(text).unwrap(), raw.as_bytes());
        }
        assert!(unbase64("a b").is_none());
    }
}
