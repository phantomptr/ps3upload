//! A phone as a controller for what plays on this computer. While somebody wants that, a second small server listens in the
//! network. It has the page of the controller and nothing else: no way to the API, to files or to the PS3. A phone needs the
//! key from the QR code, and then the person at the computer has to let it in. What it sends is seven bytes, a pad's state,
//! and that goes to the app's page alone.
//!
//! It ends when the page that asked for it is gone.

use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::{broadcast, oneshot};

use crate::log;

/// The same address every time, so that a phone can keep it. Taken: any other.
const PORT: u16 = 19511;
const MOST: usize = 4;
/// So long a phone has to say its key.
const HELLO: Duration = Duration::from_secs(5);
const REST: [u8; 7] = [0, 0, 0, 128, 128, 128, 128];
/// A phone answers by itself when it is asked. After `SILENT` it presses nothing any more, after `GONE` it is off the list.
const ASKS: Duration = Duration::from_secs(2);
const SILENT: Duration = Duration::from_secs(5);
const GONE: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Phone {
    pub id: u8,
    /// What it calls itself.
    pub name: String,
    pub allowed: bool,
}

#[derive(Clone, Debug)]
enum Event {
    /// Another list of phones.
    Phones,
    Pad(u8, [u8; 7]),
    /// One was let in or sent away.
    Decided,
}

struct Door {
    key: String,
    phones: Mutex<BTreeMap<u8, Phone>>,
    events: broadcast::Sender<Event>,
}

struct Open {
    door: Arc<Door>,
    address: SocketAddr,
    /// Dropped: the server ends.
    _end: oneshot::Sender<()>,
}

#[derive(Default)]
pub struct Phones {
    open: tokio::sync::Mutex<Option<Open>>,
}

#[derive(Debug, Serialize)]
pub struct Invitation {
    pub url: String,
    /// The same as a QR code: one path for all of its dark squares, in a square of `size`.
    pub path: String,
    pub size: i32,
}

/// The address phones in the same network reach this computer at: that of the way to the PS3.
fn own_address(towards: &str) -> Option<IpAddr> {
    let probe = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    // Nothing is sent: only the way there is looked up.
    probe.connect((towards, 9)).ok()?;
    let ip = probe.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

fn square(url: &str) -> Option<(String, i32)> {
    use qrcodegen::{QrCode, QrCodeEcc};
    let code = QrCode::encode_text(url, QrCodeEcc::Medium).ok()?;
    let mut path = String::new();
    for y in 0..code.size() {
        for x in 0..code.size() {
            if code.get_module(x, y) {
                path.push_str(&format!("M{x} {y}h1v1h-1z"));
            }
        }
    }
    Some((path, code.size()))
}

impl Phones {
    /// Opens the door, or says again where it is. `towards`: the PS3 that is played.
    pub async fn invite(&self, towards: &str) -> Result<Invitation, String> {
        let mut open = self.open.lock().await;
        if open.is_none() {
            *open = Some(begin().await.map_err(|e| e.to_string())?);
        }
        let now = open.as_ref().expect("it was just opened");
        let ip =
            own_address(towards).ok_or("This computer is in no network that a phone reaches")?;
        // After `#` it is not sent with the request, and stands in no log.
        let url =
            format!("http://{}/pad#{}", SocketAddr::new(ip, now.address.port()), now.door.key);
        let (path, size) = square(&url).ok_or("The code could not be made")?;
        Ok(Invitation { url, path, size })
    }

    pub async fn close(&self) {
        if let Some(open) = self.open.lock().await.take() {
            // Those that are in do not end with the server.
            open.door.phones.lock().unwrap().clear();
            let _ = open.door.events.send(Event::Decided);
            log::note("Phones as controllers: closed");
        }
    }

    async fn door(&self) -> Option<Arc<Door>> {
        self.open.lock().await.as_ref().map(|o| o.door.clone())
    }

    /// The app's page: hears of phones and what they press, and decides. When it goes, the door closes.
    pub async fn host(&self, mut page: WebSocket) {
        let Some(door) = self.door().await else { return };
        let mut events = door.events.subscribe();
        let list = |door: &Door| {
            let all: Vec<_> = door.phones.lock().unwrap().values().cloned().collect();
            Message::Text(json!({ "phones": all }).to_string().into())
        };
        if page.send(list(&door)).await.is_err() {
            return self.close().await;
        }
        loop {
            let out = tokio::select! {
                event = events.recv() => match event {
                    Ok(Event::Pad(id, state)) => Message::Binary([&[id][..], &state].concat().into()),
                    // Too many at once: the newest states come again soon.
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => list(&door),
                    Err(broadcast::error::RecvError::Closed) => break,
                },
                got = page.recv() => match got {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(choice) = serde_json::from_str::<Choice>(&text) {
                            door.decide(choice);
                        }
                        continue;
                    }
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                    Some(Ok(_)) => continue,
                },
            };
            if page.send(out).await.is_err() {
                break;
            }
        }
        self.close().await;
    }
}

#[derive(Deserialize)]
struct Choice {
    id: u8,
    /// false: it is sent away.
    allow: bool,
}

impl Door {
    fn decide(&self, Choice { id, allow }: Choice) {
        {
            let mut phones = self.phones.lock().unwrap();
            if allow {
                if let Some(phone) = phones.get_mut(&id) {
                    phone.allowed = true;
                }
            } else {
                phones.remove(&id);
            }
        }
        let _ = self.events.send(Event::Decided);
        let _ = self.events.send(Event::Phones);
    }

    fn knows(&self, key: &str) -> bool {
        // As long for a wrong one as for the right one.
        let differ = key.bytes().zip(self.key.bytes()).fold(0, |all, (a, b)| all | (a ^ b));
        key.len() == self.key.len() && differ == 0
    }

    fn enter(&self, name: &str) -> Option<u8> {
        let clean: String = name.chars().filter(|c| !c.is_control()).take(30).collect();
        let name = if clean.trim().is_empty() { "Phone".into() } else { clean.trim().to_string() };
        let mut phones = self.phones.lock().unwrap();
        let id = (1..=MOST as u8).find(|id| !phones.contains_key(id))?;
        phones.insert(id, Phone { id, name, allowed: false });
        drop(phones);
        let _ = self.events.send(Event::Phones);
        Some(id)
    }

    /// `None`: it was sent away.
    fn is_allowed(&self, id: u8) -> Option<bool> {
        self.phones.lock().unwrap().get(&id).map(|p| p.allowed)
    }

    async fn serve(&self, mut phone: WebSocket) {
        #[derive(Deserialize)]
        struct Hello {
            key: String,
            #[serde(default)]
            name: String,
        }
        let say = |what: &str| Message::Text(json!({ "type": what }).to_string().into());
        let hello = match tokio::time::timeout(HELLO, phone.recv()).await {
            Ok(Some(Ok(Message::Text(text)))) => serde_json::from_str::<Hello>(&text).ok(),
            _ => None,
        };
        let Some(hello) = hello.filter(|h| self.knows(&h.key)) else {
            // Whoever guesses has to wait each time.
            tokio::time::sleep(Duration::from_secs(1)).await;
            let _ = phone.send(say("wrong")).await;
            return;
        };
        let mut events = self.events.subscribe();
        let Some(id) = self.enter(&hello.name) else {
            let _ = phone.send(say("full")).await;
            return;
        };
        let mut told = false;
        let _ = phone.send(say("wait")).await;
        let mut asks = tokio::time::interval(ASKS);
        let mut heard = tokio::time::Instant::now();
        let mut silent = false;
        loop {
            tokio::select! {
                _ = asks.tick() => {
                    // One that lost its Wi-Fi with a button held must not hold it for ever.
                    if !silent && heard.elapsed() > SILENT {
                        silent = true;
                        let _ = self.events.send(Event::Pad(id, REST));
                    }
                    let sent = tokio::time::timeout(ASKS, phone.send(Message::Ping(Vec::new().into())));
                    if heard.elapsed() > GONE || !matches!(sent.await, Ok(Ok(()))) {
                        break;
                    }
                }
                got = phone.recv() => match got.inspect(|_| {
                    heard = tokio::time::Instant::now();
                    silent = false;
                }) {
                    Some(Ok(Message::Binary(b))) => {
                        if let (true, Ok(state)) = (told, <[u8; 7]>::try_from(&b[..])) {
                            let _ = self.events.send(Event::Pad(id, state));
                        }
                    }
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                    Some(Ok(_)) => {}
                },
                event = events.recv() => {
                    // Its own presses come by here too.
                    if matches!(event, Ok(Event::Pad(..) | Event::Phones)) {
                        continue;
                    }
                    if matches!(event, Err(broadcast::error::RecvError::Closed)) {
                        break;
                    }
                    match self.is_allowed(id) {
                        Some(true) if !told => {
                            told = true;
                            let _ = phone.send(say("on")).await;
                        }
                        Some(_) => {}
                        None => {
                            let _ = phone.send(say("off")).await;
                            break;
                        }
                    }
                }
            }
        }
        // Whatever it held is let go.
        let _ = self.events.send(Event::Pad(id, REST));
        self.phones.lock().unwrap().remove(&id);
        let _ = self.events.send(Event::Phones);
    }
}

async fn begin() -> std::io::Result<Open> {
    let any = Ipv4Addr::UNSPECIFIED;
    let listener = match tokio::net::TcpListener::bind((any, PORT)).await {
        Ok(listener) => listener,
        Err(_) => tokio::net::TcpListener::bind((any, 0)).await?,
    };
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|e| std::io::Error::other(e.to_string()))?;
    let door = Arc::new(Door {
        key: random.iter().map(|b| format!("{b:02x}")).collect(),
        phones: Mutex::default(),
        events: broadcast::channel(256).0,
    });
    let (end, ended) = oneshot::channel::<()>();
    let address = listener.local_addr()?;
    let router = router(door.clone());
    tokio::spawn(async move {
        tokio::select! {
            _ = axum::serve(listener, router) => {}
            // Its open connections end with it.
            _ = ended => {}
        }
    });
    log::note("Phones as controllers: open");
    Ok(Open { door, address, _end: end })
}

fn router(door: Arc<Door>) -> Router {
    Router::new()
        .route("/pad/ws", get(enter))
        .route("/pad", get(crate::api::page))
        .route("/icon.svg", get(crate::api::page))
        .route("/theme-boot.js", get(crate::api::page))
        .route("/assets/{file}", get(crate::api::page))
        .with_state(door)
}

async fn enter(
    State(door): State<Arc<Door>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    // Only the page from here, at this computer's own address: no other page in a phone's browser.
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or_default();
    let own = headers.get(header::ORIGIN).is_some_and(|o| *o == *format!("http://{host}"));
    if !own || host.parse::<SocketAddr>().is_err() {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(512).on_upgrade(move |phone| async move { door.serve(phone).await })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lets_in_whom_it_was_told() {
        let door =
            Door { key: "abc".into(), phones: Mutex::default(), events: broadcast::channel(16).0 };
        assert!(door.knows("abc"));
        assert!(!door.knows("abd") && !door.knows("ab") && !door.knows("") && !door.knows("abcd"));
        let id = door.enter(" A\u{7}nna's phone ").unwrap();
        assert_eq!(door.phones.lock().unwrap()[&id].name, "Anna's phone");
        assert_eq!(door.is_allowed(id), Some(false));
        door.decide(Choice { id, allow: true });
        assert_eq!(door.is_allowed(id), Some(true));
        door.decide(Choice { id: 99, allow: true });
        for _ in 1..MOST {
            assert!(door.enter("").is_some());
        }
        assert!(door.enter("one too many").is_none());
        door.decide(Choice { id, allow: false });
        assert_eq!(door.is_allowed(id), None);
    }

    #[test]
    fn makes_a_code() {
        let (path, size) = square("http://192.168.1.5:19511/pad#0123456789abcdef").unwrap();
        assert!(size >= 21 && path.starts_with("M0 0h1v1h-1z") && path.len() < 40_000);
    }

    #[tokio::test]
    async fn has_nothing_but_the_pad() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let phones = Phones::default();
        *phones.open.lock().await = Some(begin().await.unwrap());
        let port = phones.open.lock().await.as_ref().unwrap().address.port();
        let ask = |line: &str, more: &str| {
            let request = format!(
                "{line} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{more}Connection: close\r\n\r\n"
            );
            async move {
                let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                s.write_all(request.as_bytes()).await.unwrap();
                let mut answer = Vec::new();
                let _ = s.read_to_end(&mut answer).await;
                String::from_utf8_lossy(&answer).split(' ').nth(1).unwrap_or("").to_string()
            }
        };
        for no in [
            "GET /api/version",
            "GET /api/consoles",
            "POST /api/phone",
            "GET /mcp",
            "GET /",
            "GET /pad/x",
            "GET /assets/../../x",
        ] {
            assert_eq!(ask(no, "").await, "404", "{no}");
        }
        let ws = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
        for origin in ["", "Origin: http://evil.example\r\n"] {
            let more = format!("{ws}{origin}");
            assert_ne!(ask("GET /pad/ws", &more).await, "101", "{origin}");
        }
        phones.close().await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_err());
    }
}
