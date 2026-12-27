//! Whether assistants may change something or only look, and what they did last.
//!
//! The switch is in the app (MCP & API) and is kept in `assistants.json`; `PS3UPLOAD_MCP_READ_ONLY=1` in the engine's
//! environment holds it at "only look". No assistant's tool gets to it (`routes::Route::closed`).

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::routes::Does;
use crate::{jobs::now_ms, log, store};

const ENV: &str = "PS3UPLOAD_MCP_READ_ONLY";
const FILE: &str = "assistants.json";
const MOST_CALLS: usize = 100;

#[derive(Serialize, Deserialize)]
struct Saved {
    read_only: bool,
}

pub struct Rights {
    file: PathBuf,
    locked: bool,
    setting: Mutex<bool>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct View {
    /// What counts.
    pub read_only: bool,
    pub setting: bool,
    pub locked: bool,
}

impl Rights {
    pub fn open(state: &Path) -> Self {
        let yes = |v: String| ["1", "true", "yes"].contains(&v.trim().to_lowercase().as_str());
        Self::with(state, std::env::var(ENV).is_ok_and(yes))
    }

    fn with(state: &Path, locked: bool) -> Self {
        let file = state.join(FILE);
        let mut setting = false;
        if file.exists() {
            setting = store::load::<Saved>(&file).map(|s| s.read_only).unwrap_or_else(|| {
                // A damaged one may have said "only look": so it is until somebody sets it again.
                let _ = store::save(&file, &Saved { read_only: true }, true);
                true
            });
        }
        Self { file, locked, setting: Mutex::new(setting) }
    }

    pub fn view(&self) -> View {
        let setting = *self.setting.lock().unwrap();
        View { read_only: setting || self.locked, setting, locked: self.locked }
    }

    pub fn set(&self, read_only: bool) -> std::io::Result<View> {
        {
            let mut setting = self.setting.lock().unwrap();
            store::save(&self.file, &Saved { read_only }, true)?;
            *setting = read_only;
        }
        let what = if read_only { "only look" } else { "change things" };
        log::note(&format!("Assistants may {what} (set in the app)"));
        Ok(self.view())
    }

    /// What a call that is not allowed is told.
    pub fn refusal(&self) -> String {
        let how = if self.locked {
            "by PS3UPLOAD_MCP_READ_ONLY in the engine's environment"
        } else {
            "in the app, under MCP & API"
        };
        format!("Assistants may only look here: the user set that {how}. Only they can change it. Tell them what you wanted to do")
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Client {
    pub name: String,
    pub version: Option<String>,
    /// When it said hello, in milliseconds since 1970.
    pub at: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Call {
    pub at: u64,
    pub tool: &'static str,
    pub title: &'static str,
    /// The file, game or address it was about.
    pub target: Option<String>,
    pub does: Does,
    /// `done`, `failed`, `refused` (nobody let it), or `asked`: the person is asked first.
    pub result: &'static str,
    pub why: Option<String>,
}

/// In memory only: gone with the engine.
#[derive(Default)]
pub struct Calls {
    all: Mutex<VecDeque<Call>>,
    client: Mutex<Option<Client>>,
}

impl Calls {
    /// A client says who it is when it connects.
    pub fn hello(&self, info: &serde_json::Value) {
        let text = |key: &str| {
            let text: String = info[key].as_str()?.chars().filter(|c| !c.is_control()).collect();
            Some(text.chars().take(60).collect::<String>()).filter(|t| !t.is_empty())
        };
        let Some(name) = text("title").or_else(|| text("name")) else { return };
        let client = Client { name, version: text("version"), at: now_ms() };
        *self.client.lock().unwrap() = Some(client);
    }

    pub fn add(&self, call: Call) {
        if call.does != Does::Reads {
            let why = call.why.as_deref().map(|w| format!(", {w}")).unwrap_or_default();
            let target = call.target.as_deref().unwrap_or_default();
            log::note(&format!("An assistant: {} {target}: {}{why}", call.tool, call.result));
        }
        let mut all = self.all.lock().unwrap();
        all.push_front(call);
        all.truncate(MOST_CALLS);
    }

    pub fn view(&self) -> serde_json::Value {
        serde_json::json!({ "client": *self.client.lock().unwrap(), "calls": *self.all.lock().unwrap() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_switch_is_kept_and_the_environment_wins() {
        let dir = tempfile::tempdir().unwrap();
        let rights = Rights::with(dir.path(), false);
        assert_eq!(rights.view(), View { read_only: false, setting: false, locked: false });
        assert!(rights.set(true).unwrap().read_only);
        assert!(Rights::with(dir.path(), false).view().read_only);
        rights.set(false).unwrap();
        assert!(!Rights::with(dir.path(), false).view().read_only);
        let locked = Rights::with(dir.path(), true);
        assert_eq!(
            locked.set(false).unwrap(),
            View { read_only: true, setting: false, locked: true }
        );
        assert!(locked.refusal().contains(ENV) && !rights.refusal().contains(ENV));
        std::fs::write(dir.path().join(FILE), "not json").unwrap();
        for _ in 0..2 {
            assert!(Rights::with(dir.path(), false).view().read_only);
        }
    }

    #[test]
    fn remembers_the_last_calls() {
        let calls = Calls::default();
        for n in 0..MOST_CALLS + 5 {
            calls.add(Call {
                at: n as u64,
                tool: "files_list",
                title: "",
                target: None,
                does: Does::Reads,
                result: "done",
                why: None,
            });
        }
        calls.hello(&serde_json::json!({ "name": "x\ny", "version": "1" }));
        calls.hello(&serde_json::json!({}));
        let view = calls.view();
        assert_eq!(view["calls"].as_array().unwrap().len(), MOST_CALLS);
        assert_eq!(view["calls"][0]["at"], MOST_CALLS + 4);
        assert_eq!(view["client"]["name"], "xy");
    }
}
