//! Messages to a phone, by the services people have for that: ntfy, Discord, Telegram, or an address of their own. Only
//! where somebody added one, and only the name of what was sent, the PS3's name and its temperature go there.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::http::{self, Url};
use crate::jobs::{now_ms, Queue, Status};
use crate::log;
use crate::store::{self, Consoles};

/// From here on a PS3 is too warm, and here it is well again.
const HOT: u8 = 80;
const COOL: u8 = 74;
/// Not every few minutes about the same.
const AGAIN: u64 = 30 * 60_000;
const MOST: usize = 10;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Service {
    /// The address of a topic: https://ntfy.sh/my-topic
    Ntfy,
    /// The address of a channel's webhook.
    Discord,
    /// A bot's token, and the chat it writes to.
    Telegram,
    /// Gets `{ event, title, message }`.
    Webhook,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Channel {
    id: String,
    service: Service,
    /// Whoever knows it can write there: it is shown to nobody again.
    secret: String,
    #[serde(default)]
    chat: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Events {
    pub done: bool,
    pub failed: bool,
    pub hot: bool,
}

impl Default for Events {
    fn default() -> Self {
        Self { done: true, failed: true, hot: true }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Settings {
    channels: Vec<Channel>,
    events: Events,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct ChannelView {
    pub id: String,
    pub service: Service,
    /// Where it goes, without what is secret: `ntfy.sh/…opic`.
    pub at: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct View {
    pub channels: Vec<ChannelView>,
    pub events: Events,
}

#[derive(Deserialize)]
pub struct NewChannel {
    pub service: Service,
    /// The address, or a Telegram bot's token.
    pub secret: String,
    #[serde(default)]
    pub chat: String,
}

#[derive(Clone, Copy, PartialEq)]
enum Event {
    Done,
    Failed,
    Hot,
    Test,
}

impl Event {
    fn word(self) -> &'static str {
        match self {
            Event::Done => "done",
            Event::Failed => "failed",
            Event::Hot => "hot",
            Event::Test => "test",
        }
    }
}

pub struct Alerts {
    path: PathBuf,
    now: Mutex<Settings>,
    /// PS3s that are too warm, and when that was said.
    hot: Mutex<HashMap<String, u64>>,
}

/// The last few letters, so that somebody knows which one it is.
fn end(text: &str) -> String {
    let all: Vec<char> = text.chars().collect();
    format!("…{}", all[all.len().saturating_sub(4)..].iter().collect::<String>())
}

impl Channel {
    fn check(&self) -> Result<(), String> {
        if self.service == Service::Telegram {
            let (bot, key) = self.secret.split_once(':').unwrap_or_default();
            let digits = |t: &str| !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit());
            let fits = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
            if !digits(bot) || key.len() < 20 || !key.bytes().all(fits) {
                return Err("This is not the token of a Telegram bot".into());
            }
            let chat = self.chat.strip_prefix(['-', '@']).unwrap_or(&self.chat);
            if chat.is_empty() || !chat.bytes().all(fits) {
                return Err("Telegram also needs the chat's number".into());
            }
            return Ok(());
        }
        let url = Url::parse(&self.secret)?;
        let host = url.host.to_ascii_lowercase();
        match self.service {
            Service::Discord
                if !url.tls
                    || !["discord.com", "discordapp.com"].contains(&host.as_str())
                    || !url.path.starts_with("/api/webhooks/") =>
            {
                Err("This is not the address of a Discord webhook".into())
            }
            Service::Ntfy if self.topic().is_none() => {
                Err("This is not the address of an ntfy topic, like https://ntfy.sh/my-topic"
                    .into())
            }
            _ => Ok(()),
        }
    }

    /// The server's address and the topic's name.
    fn topic(&self) -> Option<(String, String)> {
        let url = Url::parse(&self.secret).ok()?;
        let name = url.path.strip_prefix('/')?.trim_end_matches('/').to_string();
        let fits = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
        if name.is_empty() || !name.bytes().all(fits) {
            return None;
        }
        let whole = self.secret.trim().trim_end_matches('/');
        Some((whole[..whole.len() - name.len()].to_string(), name))
    }

    fn view(&self) -> ChannelView {
        let at = match self.service {
            Service::Telegram => format!("Telegram {}", self.chat),
            _ => {
                let host = Url::parse(&self.secret).map(|u| u.host).unwrap_or_default();
                format!("{host}/{}", end(&self.secret))
            }
        };
        ChannelView { id: self.id.clone(), service: self.service, at }
    }

    /// Where to, and what.
    fn letter(&self, event: Event, title: &str, message: &str) -> (String, Value) {
        let both = format!("{title}\n{message}");
        match self.service {
            Service::Ntfy => {
                let (server, topic) = self.topic().unwrap_or_default();
                let tag = match event {
                    Event::Failed => "warning",
                    Event::Hot => "fire",
                    _ => "video_game",
                };
                (
                    server,
                    json!({ "topic": topic, "title": title, "message": message, "tags": [tag] }),
                )
            }
            // Nobody is called by what a file is named.
            Service::Discord => (
                self.secret.clone(),
                json!({ "content": both, "allowed_mentions": { "parse": [] } }),
            ),
            Service::Telegram => (
                format!("https://api.telegram.org/bot{}/sendMessage", self.secret),
                json!({ "chat_id": self.chat, "text": both }),
            ),
            Service::Webhook => (
                self.secret.clone(),
                json!({ "event": event.word(), "title": title, "message": message }),
            ),
        }
    }

    async fn send(&self, event: Event, title: &str, message: &str) -> Result<(), String> {
        let (to, what) = self.letter(event, title, message);
        http::post(&Url::parse(&to)?, &what.to_string()).await
    }
}

impl Alerts {
    pub fn open(state: &Path) -> Arc<Self> {
        let path = state.join("alerts.json");
        let now = Mutex::new(store::load(&path).unwrap_or_default());
        Arc::new(Self { path, now, hot: Mutex::default() })
    }

    pub fn view(&self) -> View {
        let now = self.now.lock().unwrap();
        View {
            channels: now.channels.iter().map(Channel::view).collect(),
            events: now.events.clone(),
        }
    }

    fn change(&self, f: impl FnOnce(&mut Settings) -> Result<(), String>) -> Result<View, String> {
        {
            let mut now = self.now.lock().unwrap();
            let mut next = now.clone();
            f(&mut next)?;
            store::save(&self.path, &next, true).map_err(|e| e.to_string())?;
            *now = next;
        }
        Ok(self.view())
    }

    pub fn add(&self, new: NewChannel) -> Result<View, String> {
        let id = format!("{:x}", now_ms());
        let (secret, chat) = (new.secret.trim().to_string(), new.chat.trim().to_string());
        let channel = Channel { id, service: new.service, secret, chat };
        channel.check()?;
        self.change(|s| {
            if s.channels.len() >= MOST {
                return Err("There are too many already".into());
            }
            let same = |c: &Channel| (&c.secret, &c.chat) == (&channel.secret, &channel.chat);
            if s.channels.iter().any(same) {
                return Err("This one is there already".into());
            }
            s.channels.push(channel);
            Ok(())
        })
    }

    pub fn remove(&self, id: &str) -> Result<View, String> {
        self.change(|s| {
            s.channels.retain(|c| c.id != id);
            Ok(())
        })
    }

    pub fn choose(&self, events: Events) -> Result<View, String> {
        self.change(|s| {
            s.events = events;
            Ok(())
        })
    }

    /// Tells why it did not arrive.
    pub async fn test(&self, id: &str) -> Result<(), String> {
        let find = |s: &Settings| s.channels.iter().find(|c| c.id == id).cloned();
        let channel = find(&self.now.lock().unwrap()).ok_or("This one is not on the list")?;
        channel.send(Event::Test, "PS3Upload", "This is how it will tell you.").await
    }

    async fn tell(&self, event: Event, title: &str, message: &str) {
        let (channels, events) = {
            let now = self.now.lock().unwrap();
            (now.channels.clone(), now.events.clone())
        };
        let wanted = match event {
            Event::Done => events.done,
            Event::Failed => events.failed,
            Event::Hot => events.hot,
            Event::Test => true,
        };
        if !wanted {
            return;
        }
        for channel in channels {
            if let Err(why) = channel.send(event, title, message).await {
                // Never with the address: that is the secret.
                log::note(&format!("A message by {:?} did not arrive: {why}", channel.service));
            }
        }
    }

    /// Whether it has to be said now that a PS3 is this warm.
    fn is_news(&self, console: &str, degrees: u8, now: u64) -> bool {
        let mut hot = self.hot.lock().unwrap();
        let said = hot.get(console).copied();
        if degrees >= HOT && said.is_none_or(|t| now.saturating_sub(t) >= AGAIN) {
            hot.insert(console.into(), now);
            return true;
        }
        if degrees <= COOL && said.is_some_and(|t| now.saturating_sub(t) >= AGAIN) {
            hot.remove(console);
        }
        false
    }

    /// Everybody who hears how warm a PS3 is tells it here.
    pub fn heat(self: &Arc<Self>, console: &str, name: &str, degrees: u8) {
        if self.is_news(console, degrees, now_ms()) {
            let (me, name) = (self.clone(), name.to_string());
            tokio::spawn(async move {
                let text =
                    format!("{degrees} °C. Give it room to breathe, or turn Smart cooling on.");
                me.tell(Event::Hot, &format!("{name} is too warm"), &text).await;
            });
        }
    }

    /// Follows the transfers: a failed one is told at once, good ones when all of them are over.
    pub async fn run(self: Arc<Self>, queue: Arc<Queue>, consoles: Arc<Consoles>) {
        let mut before: Option<HashMap<String, Status>> = None;
        let mut done: Vec<String> = Vec::new();
        loop {
            tokio::time::sleep(Duration::from_secs(4)).await;
            let views = queue.views();
            let now: HashMap<_, _> = views.iter().map(|j| (j.id.clone(), j.status)).collect();
            if let Some(before) = &before {
                for j in &views {
                    // A quick one can be over before it was seen.
                    let open = before.get(&j.id).is_none_or(|s| !s.is_over());
                    let name = file_name(&j.source);
                    if open && j.status == Status::Done {
                        done.push(name);
                    } else if open && j.status == Status::Failed {
                        let ps3 = consoles.get(&j.console).map(|c| c.name).unwrap_or_default();
                        let why = j.message.clone().unwrap_or_default();
                        self.tell(Event::Failed, &format!("{name} stopped ({ps3})"), &why).await;
                    }
                }
            }
            before = Some(now);
            let more = views.iter().any(|j| matches!(j.status, Status::Running | Status::Queued));
            if !more && !done.is_empty() {
                let title =
                    if done.len() == 1 { "A transfer is done" } else { "All transfers are done" };
                self.tell(Event::Done, title, &some_of(&done)).await;
                done.clear();
            }
        }
    }
}

fn file_name(path: &str) -> String {
    path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(path).to_string()
}

fn some_of(names: &[String]) -> String {
    let more = names.len().saturating_sub(5);
    let first = names[..names.len() - more].join("\n");
    if more == 0 {
        first
    } else {
        format!("{first}\nand {more} more")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new(service: Service, secret: &str, chat: &str) -> NewChannel {
        NewChannel { service, secret: secret.into(), chat: chat.into() }
    }

    #[test]
    fn takes_what_fits_and_shows_no_secret() {
        let dir = tempfile::tempdir().unwrap();
        let alerts = Alerts::open(dir.path());
        let token = "123456:AAbbCCddEEffGGhhIIjjKKllMMnn-_o";
        for bad in [
            new(Service::Ntfy, "https://ntfy.sh/", ""),
            new(Service::Ntfy, "ntfy.sh/topic", ""),
            new(Service::Discord, "https://discord.com.evil.com/api/webhooks/1/x", ""),
            new(Service::Discord, "http://discord.com/api/webhooks/1/x", ""),
            new(Service::Telegram, token, ""),
            new(Service::Telegram, "123/../x", "5"),
            new(Service::Webhook, "file:///etc/passwd", ""),
        ] {
            assert!(alerts.add(bad).is_err());
        }
        alerts.add(new(Service::Ntfy, " https://ntfy.sh/my-secret-topic ", "")).unwrap();
        assert!(alerts.add(new(Service::Ntfy, "https://ntfy.sh/my-secret-topic", "")).is_err());
        alerts.change(|s| (s.channels[0].id = "one".into(), Ok(())).1).unwrap();
        alerts.add(new(Service::Telegram, token, "-1005")).unwrap();
        let text = serde_json::to_string(&Alerts::open(dir.path()).view()).unwrap();
        assert!(!text.contains("secret") && !text.contains("AAbb"), "{text}");
        assert!(text.contains("ntfy.sh/…opic") && text.contains("-1005"), "{text}");
        assert_eq!(alerts.remove("one").unwrap().channels.len(), 1);
    }

    #[test]
    fn writes_as_each_service_wants_it() {
        let c = |service, secret: &str| Channel {
            id: String::new(),
            service,
            secret: secret.into(),
            chat: "5".into(),
        };
        let (to, what) = c(Service::Ntfy, "https://my.ntfy:8080/t-1").letter(Event::Hot, "A", "B");
        assert_eq!(to, "https://my.ntfy:8080/");
        assert_eq!((&what["topic"], &what["title"]), (&json!("t-1"), &json!("A")));
        let (to, what) = c(Service::Telegram, "1:x").letter(Event::Done, "A", "B");
        assert_eq!(to, "https://api.telegram.org/bot1:x/sendMessage");
        assert_eq!(what, json!({ "chat_id": "5", "text": "A\nB" }));
        let (_, what) = c(Service::Discord, "x").letter(Event::Done, "@everyone", "B");
        assert_eq!(what["allowed_mentions"]["parse"], json!([]));
    }

    #[test]
    fn says_once_that_it_is_warm() {
        let dir = tempfile::tempdir().unwrap();
        let alerts = Alerts::open(dir.path());
        assert!(!alerts.is_news("a", 79, 0));
        assert!(alerts.is_news("a", 80, 1));
        assert!(!alerts.is_news("a", 90, 2));
        assert!(alerts.is_news("b", 85, 2));
        assert!(!alerts.is_news("a", 70, 3) && !alerts.is_news("a", 81, 4));
        assert!(alerts.is_news("a", 81, 1 + AGAIN));
    }

    #[test]
    fn names_a_few() {
        assert_eq!(file_name("C:\\x\\a b.pkg"), "a b.pkg");
        let names: Vec<_> = (0..7).map(|n| n.to_string()).collect();
        assert_eq!(some_of(&names), "0\n1\n2\n3\n4\nand 2 more");
        assert_eq!(some_of(&names[..1]), "0");
    }
}
