//! Asking the person before something that does not come back, whatever the assistant decided.
//!
//! An assistant's app that can show a question says so in every request (`elicitation`, version 2026-07-28). Then the
//! first call is answered with the question, and the tool runs when the same call comes back with a yes. With other
//! apps it is up to them and to the tools' descriptions.
//!
//! A yes is good for one run of exactly the call that was shown, from the same address, for five minutes.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::routes::Does;
use super::rpc::META_ABILITIES;
use super::tools::{self, Args, Tool};

/// The question's name in `inputRequests` and `inputResponses`.
const KEY: &str = "confirm";
const GOOD_FOR: Duration = Duration::from_secs(300);
/// Nobody reads a question and answers it sooner. Some apps answer by themselves, at once.
const HUMAN: Duration = Duration::from_secs(1);
const MOST: usize = 64;
/// `0`: nobody is there to be asked.
const ENV: &str = "PS3UPLOAD_MCP_ASK";

#[derive(Debug, PartialEq)]
pub enum Verdict {
    Run,
    /// The answer that asks.
    Ask(Value),
    No,
    /// Something came back that nobody decided.
    Nobody(&'static str),
}

pub const SAID_NO: &str = "PS3Upload asked the user itself, and they said no. Nothing was done. Do not try it another way: ask what they want instead";
const TOO_SOON: &str = "Nothing was done: this app answered PS3Upload's question by itself, before the user could see it. The user did not refuse. Tell them so, and that the app's settings for approvals may be the reason. Do not try it another way; they can do it in PS3Upload";
const CLOSED: &str = "Nothing was done: PS3Upload's question to the user came back without a yes or a no. The app closed it or could not show it. The user did not refuse. Tell them so, and do not try it another way; they can do it in PS3Upload, or ask you to try again";

pub struct Asks {
    on: bool,
    at_least: Duration,
    open: Mutex<HashMap<String, (String, Instant)>>,
}

/// Not everything that is marked as able to lose something: a question for every file would be answered without
/// reading.
fn worth_it(tool: &Tool, args: &Args) -> bool {
    match tool.name {
        "send" | "game_updates_install" | "install_on_ps3" => false,
        "copy_on_ps3" => args.flag("move"),
        "game_folder_send" => args.flag("replace"),
        "api_request" => tools::does(tool, args) != Does::Reads,
        _ => tool.does == Does::Loses,
    }
}

fn can_ask(params: &Value) -> bool {
    let form = &params["_meta"][META_ABILITIES]["elicitation"];
    form.as_object().is_some_and(|f| f.is_empty() || f.contains_key("form"))
}

/// Text on one line, with nothing in it that hides or turns it; a long one as its start and its end.
fn short(text: &str) -> String {
    let odd = |c: char| {
        c.is_control()
            || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
    };
    let all: Vec<char> = text.chars().map(|c| if odd(c) { ' ' } else { c }).collect();
    if all.len() <= 300 {
        return all.into_iter().collect();
    }
    let (start, end) = (&all[..180], &all[all.len() - 100..]);
    format!(
        "{}... ({} more characters) ...{}",
        start.iter().collect::<String>(),
        all.len() - 280,
        end.iter().collect::<String>()
    )
}

fn question(tool: &Tool, args: &Args, console: Option<&str>) -> String {
    let on = console.map_or_else(|| "with your PS3".to_string(), |c| format!("on {}", short(c)));
    let mut lines =
        vec![format!("An assistant wants to do this {on}: {}. It may not be undone.", tool.title)];
    let shown = args.0.iter().filter(|(name, v)| *name != "console" && !v.is_null());
    lines.extend(shown.map(|(name, value)| {
        let value = value.as_str().map_or_else(|| value.to_string(), Into::into);
        format!("{}: {}", short(name), short(&value))
    }));
    lines.join("\n")
}

impl Asks {
    pub fn from_env() -> Self {
        Self::new(std::env::var(ENV).map_or(true, |v| v.trim() != "0"), HUMAN)
    }

    pub fn new(on: bool, at_least: Duration) -> Self {
        Self { on, at_least, open: Mutex::default() }
    }

    /// `from`: the caller's address; `console`: the PS3's name.
    pub fn check(
        &self,
        tool: &Tool,
        args: &Args,
        params: &Value,
        from: &str,
        console: Option<&str>,
    ) -> Verdict {
        if !self.on || !can_ask(params) || !worth_it(tool, args) {
            return Verdict::Run;
        }
        let call = json!([from, tool.name, args.0]).to_string();
        let mut open = self.open.lock().unwrap();
        open.retain(|_, (_, at)| at.elapsed() < GOOD_FOR);
        let answer = &params["inputResponses"][KEY];
        if let (Some(ticket), false) = (params["requestState"].as_str(), answer.is_null()) {
            // Used up, whatever the answer is.
            let asked = open.remove(ticket).filter(|(of, _)| *of == call);
            if let Some((_, at)) = asked {
                let verdict = match answer["action"].as_str() {
                    Some("accept") => match answer["content"][KEY].as_bool() {
                        Some(true) => Verdict::Run,
                        Some(false) => Verdict::No,
                        None => Verdict::Nobody(CLOSED),
                    },
                    Some("decline") => Verdict::No,
                    _ => Verdict::Nobody(CLOSED),
                };
                let soon = at.elapsed() < self.at_least && !matches!(verdict, Verdict::Nobody(_));
                return if soon { Verdict::Nobody(TOO_SOON) } else { verdict };
            }
        }
        if open.len() >= MOST {
            let oldest = open.iter().min_by_key(|(_, (_, at))| *at).map(|(k, _)| k.clone());
            oldest.and_then(|k| open.remove(&k));
        }
        let mut random = [0; 24];
        if getrandom::fill(&mut random).is_err() {
            return Verdict::Nobody(CLOSED);
        }
        let ticket: String = random.iter().map(|b| format!("{b:02x}")).collect();
        open.insert(ticket.clone(), (call, Instant::now()));
        Verdict::Ask(json!({
            "resultType": "input_required",
            "inputRequests": { KEY: {
                "method": "elicitation/create",
                "params": {
                    "mode": "form",
                    "message": question(tool, args, console),
                    "requestedSchema": {
                        "type": "object",
                        "properties": { KEY: { "type": "boolean", "title": "Allow it once", "default": true } },
                        "required": [KEY],
                    },
                },
            } },
            "requestState": ticket,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(value: Value) -> Args {
        Args(value.as_object().unwrap().clone())
    }

    fn able(mut params: Value) -> Value {
        params["_meta"] = json!({ META_ABILITIES: { "elicitation": {} } });
        params
    }

    fn ask(asks: &Asks, name: &str, given: &Args, params: Value) -> Verdict {
        asks.check(tools::find(name).unwrap(), given, &params, "me", Some("Bob's PS3"))
    }

    fn answered(ticket: &Value, answer: Value) -> Value {
        able(json!({ "requestState": ticket, "inputResponses": { KEY: answer } }))
    }

    #[test]
    fn a_yes_is_good_for_one_run_of_that_call() {
        let asks = Asks::new(true, Duration::ZERO);
        let this = args(json!({ "console": "5", "path": "/dev_hdd0/a\u{202e}b" }));
        let Verdict::Ask(question) = ask(&asks, "files_delete", &this, able(json!({}))) else {
            panic!("it does not ask")
        };
        let text = question["inputRequests"][KEY]["params"]["message"].as_str().unwrap();
        assert!(text.contains("Bob's PS3") && text.contains("path: /dev_hdd0/a b"), "{text}");
        let yes = json!({ "action": "accept", "content": { KEY: true } });
        let ticket = &question["requestState"];
        let other = args(json!({ "console": "5", "path": "/dev_hdd0/c" }));
        let with = answered(ticket, yes.clone());
        assert!(matches!(ask(&asks, "files_delete", &other, with.clone()), Verdict::Ask(_)));
        // That used it up.
        assert!(matches!(ask(&asks, "files_delete", &this, with), Verdict::Ask(_)));
        for (answer, verdict) in [
            (yes, Verdict::Run),
            (json!({ "action": "accept", "content": { KEY: false } }), Verdict::No),
            (json!({ "action": "accept" }), Verdict::Nobody(CLOSED)),
            (json!({ "action": "decline" }), Verdict::No),
            (json!({ "action": "cancel" }), Verdict::Nobody(CLOSED)),
        ] {
            let Verdict::Ask(question) = ask(&asks, "files_delete", &this, able(json!({}))) else {
                panic!("it does not ask")
            };
            let with = answered(&question["requestState"], answer);
            assert_eq!(ask(&asks, "files_delete", &this, with), verdict);
        }
    }

    #[test]
    fn an_app_that_answers_by_itself_decides_nothing() {
        let asks = Asks::new(true, HUMAN);
        let this = args(json!({ "console": "5", "action": "restart" }));
        for answer in [
            json!({ "action": "accept", "content": { KEY: true } }),
            json!({ "action": "decline" }),
        ] {
            let Verdict::Ask(question) = ask(&asks, "power", &this, able(json!({}))) else {
                panic!("it does not ask")
            };
            let with = answered(&question["requestState"], answer);
            assert_eq!(ask(&asks, "power", &this, with), Verdict::Nobody(TOO_SOON));
        }
    }

    #[test]
    fn asks_only_about_what_does_not_come_back() {
        let asks = Asks::new(true, Duration::ZERO);
        for (name, given, asked) in [
            ("files_list", json!({}), false),
            ("send", json!({}), false),
            ("copy_on_ps3", json!({}), false),
            ("copy_on_ps3", json!({ "move": true }), true),
            ("game_close", json!({}), true),
            ("save_restore", json!({}), true),
            ("api_request", json!({ "path": "/api/version" }), false),
            ("api_request", json!({ "method": "POST", "path": "/api/discover" }), false),
            ("api_request", json!({ "method": "POST", "path": "/api/consoles/5/power" }), true),
        ] {
            let given = args(given);
            let verdict = ask(&asks, name, &given, able(json!({})));
            assert_eq!(matches!(verdict, Verdict::Ask(_)), asked, "{name}");
            // An app that cannot show it is not asked.
            assert_eq!(ask(&asks, name, &given, json!({})), Verdict::Run);
            assert_eq!(ask(&Asks::new(false, HUMAN), name, &given, able(json!({}))), Verdict::Run);
        }
    }

    #[test]
    fn a_long_value_hides_nothing_behind_its_start() {
        let text = short(&format!("a{}z", "-".repeat(5000)));
        assert!(
            text.starts_with('a') && text.ends_with('z') && text.contains("4722 more"),
            "{text}"
        );
    }
}
