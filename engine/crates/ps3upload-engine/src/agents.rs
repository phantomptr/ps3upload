//! Adds PS3Upload to the assistants of this computer, and takes it out again, when the person presses that on the
//! app's MCP & API screen. The assistant's own command writes its own settings, so what else is in there is left
//! alone. The page only names one of three assistants: the program, its arguments and the address are made here.

use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

const NAME: &str = "ps3upload";
const READS: Duration = Duration::from_secs(25);
const CHANGES: Duration = Duration::from_secs(60);
const SHELL: Duration = Duration::from_secs(4);
/// Looks for them here only: for tests.
const ONLY_HERE: &str = "PS3UPLOAD_AGENT_PATH";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Agent {
    ClaudeCode,
    Codex,
    OpenCode,
}
use Agent::*;

const ALL: [Agent; 3] = [ClaudeCode, Codex, OpenCode];

fn words(all: &[&str]) -> Vec<String> {
    all.iter().map(|s| s.to_string()).collect()
}

impl Agent {
    fn id(self) -> &'static str {
        match self {
            ClaudeCode => "claude-code",
            Codex => "codex",
            OpenCode => "opencode",
        }
    }

    fn program(self) -> &'static str {
        match self {
            ClaudeCode => "claude",
            Codex => "codex",
            OpenCode => "opencode",
        }
    }

    fn asks(self) -> Vec<String> {
        words(match self {
            ClaudeCode => &["mcp", "get", NAME],
            Codex => &["mcp", "get", NAME, "--json"],
            OpenCode => &["debug", "config"],
        })
    }

    fn adds(self, url: &str) -> Vec<String> {
        words(&match self {
            ClaudeCode => {
                vec!["mcp", "add", "--scope", "user", "--transport", "http", NAME, url]
            }
            Codex | OpenCode => vec!["mcp", "add", NAME, "--url", url],
        })
    }

    /// OpenCode has no command for it.
    fn removes(self) -> Option<Vec<String>> {
        match self {
            ClaudeCode => Some(words(&["mcp", "remove", "--scope", "user", NAME])),
            Codex => Some(words(&["mcp", "remove", NAME])),
            OpenCode => None,
        }
    }
}

/// What an assistant has under our name. No address: it starts the bridge (`bridge.rs`).
#[derive(Debug, PartialEq, Eq)]
struct Saved {
    url: Option<String>,
}

/// `None`: it does not have PS3Upload. Only our address leaves here: the answer can be all of its settings, with
/// other servers' passwords.
fn saved(agent: Agent, worked: bool, text: &str) -> Result<Option<Saved>, ()> {
    let json = || serde_json::from_str::<Value>(text).map_err(|_| ());
    match agent {
        // Without it, both of these say so and fail.
        ClaudeCode | Codex if !worked => Ok(None),
        ClaudeCode => {
            let url = text.lines().find_map(|l| l.trim().strip_prefix("URL:"));
            Ok(Some(Saved { url: url.map(|u| u.trim().into()) }))
        }
        Codex => Ok(Some(Saved { url: json()?["transport"]["url"].as_str().map(Into::into) })),
        OpenCode if !worked => Err(()),
        OpenCode => {
            let all = json()?;
            // Version 1 answers with all settings in one, version 2 with a list of its files, the last of which counts.
            let files = all.as_array().cloned().unwrap_or_else(|| vec![all]);
            let ours = files.iter().rev().find_map(|file| {
                let set = if file["info"].is_object() { &file["info"] } else { file };
                let places = [&set["mcp"]["servers"][NAME], &set["mcp"][NAME]];
                places.into_iter().find(|p| p.is_object()).cloned()
            });
            Ok(ours.map(|o| Saved { url: o["url"].as_str().map(Into::into) }))
        }
    }
}

/// OpenCode 2 adds to the folder it runs in, unless told otherwise; version 1 does not know that word.
fn wants_global(version: &str) -> bool {
    let number = version.split_whitespace().map(|w| w.trim_start_matches('v'));
    let number = number.filter_map(|w| w.split('.').next()?.parse::<u32>().ok()).next();
    number.is_some_and(|n| n >= 2)
}

fn needs_global(agent: Agent, path: &OsString) -> bool {
    let program = find(agent.program(), path).filter(|_| agent == OpenCode);
    let version = program.and_then(|p| run(&p, &words(&["--version"]), path, READS).ok());
    version.is_some_and(|v| wants_global(&v.out))
}

/// JSON as OpenCode takes it: with comments, and a comma after the last one.
fn is_settings(text: &str) -> bool {
    let mut plain = String::new();
    let mut rest = text.trim_start_matches('\u{feff}');
    while let Some(c) = rest.chars().next() {
        let skipped = if rest.starts_with("//") {
            rest.find('\n').unwrap_or(rest.len())
        } else if rest.starts_with("/*") {
            rest.find("*/").map_or(rest.len(), |end| end + 2)
        } else if c == '"' {
            let mut escaped = false;
            let end = rest[1..].find(|c| {
                let ends = c == '"' && !escaped;
                escaped = c == '\\' && !escaped;
                ends
            });
            let end = end.map_or(rest.len(), |end| end + 2);
            plain.push_str(&rest[..end]);
            end
        } else {
            if matches!(c, '}' | ']') && plain.trim_end().ends_with(',') {
                plain.truncate(plain.trim_end().len() - 1);
            }
            plain.push(c);
            c.len_utf8()
        };
        rest = &rest[skipped..];
    }
    serde_json::from_str::<Value>(&plain).is_ok_and(|all| all.is_object())
}

fn broken_words(file: &Path) -> String {
    let file = file.display();
    format!("There is a mistake in OpenCode's settings file {file}. Repair it, or remove it if you do not need it, and try again")
}

/// Where OpenCode has its settings.
fn opencode_dir() -> Option<PathBuf> {
    let own = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).filter(|d| d.is_absolute());
    own.or_else(|| home().map(|h| h.join(".config"))).map(|d| d.join("opencode"))
}

/// OpenCode passes over a file of its settings that has a mistake, and breaks off when it has to add to it, with
/// words that help nobody.
fn broken_settings(dir: &Path) -> Option<PathBuf> {
    let all = ["opencode.json", "opencode.jsonc", "config.json"].map(|name| dir.join(name));
    all.into_iter().find(|file| std::fs::read_to_string(file).is_ok_and(|text| !is_settings(&text)))
}

// ---- running them ----------------------------------------------------------------------------------

struct Ran {
    worked: bool,
    out: String,
    err: String,
}

fn drain(pipe: Option<impl Read + Send + 'static>) -> mpsc::Receiver<String> {
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || {
        let mut all = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut all);
        }
        let _ = tell.send(String::from_utf8_lossy(&all).into_owned());
    });
    told
}

fn home() -> Option<PathBuf> {
    dirs::home_dir()
}

fn run(program: &Path, args: &[String], path: &OsString, most: Duration) -> Result<Ran, String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .env("PATH", path)
        .current_dir(home().unwrap_or_else(std::env::temp_dir))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // An AppImage's libraries are for the app, not for what it starts.
    #[cfg(target_os = "linux")]
    command.env_remove("LD_LIBRARY_PATH");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let (out, err) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let start = Instant::now();
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if start.elapsed() >= most => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("It did not answer in time".into());
            }
            None => std::thread::sleep(Duration::from_millis(30)),
        }
    };
    // Something it left running may keep them open.
    let text = |from: mpsc::Receiver<String>| {
        from.recv_timeout(Duration::from_secs(1)).unwrap_or_default()
    };
    Ok(Ran { worked: status.success(), out: text(out), err: text(err) })
}

/// Where in its own code a program broke off: `at add (/app/chunk.js:7:24446)`.
fn is_trace(line: &str) -> bool {
    let place = line.trim_end_matches(')');
    line.starts_with("at ")
        && (place.ends_with("native")
            || place.contains(':') && place.ends_with(|c: char| c.is_ascii_digit()))
}

/// The last lines of what a program said, without colours and without its insides.
fn last_words(ran: &Ran) -> String {
    let text = if ran.err.trim().is_empty() { &ran.out } else { &ran.err };
    let mut plain = String::new();
    let mut all = text.chars();
    while let Some(c) = all.next() {
        if c == '\u{1b}' {
            all.by_ref().find(char::is_ascii_alphabetic);
        } else {
            plain.push(c);
        }
    }
    let lines: Vec<_> =
        plain.lines().map(str::trim).filter(|l| !l.is_empty() && !is_trace(l)).collect();
    lines[lines.len().saturating_sub(3)..].join("\n")
}

/// An app that was opened with the mouse has a short `PATH`: also what a terminal would have, and the usual places.
fn search_path() -> OsString {
    if let Some(only) = std::env::var_os(ONLY_HERE) {
        return only;
    }
    let own = std::env::var_os("PATH").unwrap_or_default();
    let mut all: Vec<PathBuf> = std::env::split_paths(&own).collect();
    if let Some(shell) = std::env::var_os("SHELL").filter(|_| cfg!(unix)) {
        const MARK: &str = "__ps3upload__";
        let args = words(&["-ilc", &format!("echo {MARK}; printenv PATH")]);
        if let Ok(ran) = run(Path::new(&shell), &args, &own, SHELL) {
            let line = ran.out.lines().skip_while(|l| l.trim() != MARK).nth(1);
            all.extend(line.into_iter().flat_map(|l| std::env::split_paths(l.trim())));
        }
    }
    let homes = [".local/bin", ".claude/local", ".npm-global/bin", ".bun/bin", ".opencode/bin"];
    let homes = homes.iter().chain(&[".volta/bin", ".cargo/bin", "AppData/Roaming/npm"]);
    all.extend(home().into_iter().flat_map(|h| homes.clone().map(move |sub| h.join(sub))));
    if cfg!(unix) {
        all.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    }
    let mut seen = std::collections::HashSet::new();
    all.retain(|d| d.is_absolute() && seen.insert(d.clone()));
    std::env::join_paths(all).unwrap_or(own)
}

fn is_program(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    path.is_file()
}

fn find(name: &str, path: &OsString) -> Option<PathBuf> {
    let endings: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat"] } else { &[""] };
    let named = |dir: PathBuf| endings.iter().map(move |e| dir.join(format!("{name}{e}")));
    std::env::split_paths(path).flat_map(named).find(|p| is_program(p))
}

// ---- how they stand, and changing that --------------------------------------------------------------

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct View {
    agent: &'static str,
    /// Its program is on this computer.
    found: bool,
    /// It has PS3Upload, at `url`; without one it starts the bridge.
    added: bool,
    url: Option<String>,
    can_remove: bool,
    /// It is there, but what it answered cannot be read.
    unclear: bool,
    /// Its command by hand needs `--global`.
    global: bool,
}

#[derive(Debug, Serialize)]
pub struct Agents {
    can: bool,
    /// What they are given.
    url: String,
    /// The program that Claude Desktop can start as a bridge.
    program: Option<PathBuf>,
    agents: Vec<View>,
}

fn url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/mcp")
}

fn look(agent: Agent, path: &OsString) -> View {
    let can_remove = agent.removes().is_some();
    let mut view = View {
        agent: agent.id(),
        found: false,
        added: false,
        url: None,
        can_remove,
        unclear: false,
        global: false,
    };
    let Some(program) = find(agent.program(), path) else { return view };
    view.found = true;
    view.global = needs_global(agent, path);
    let answer = run(&program, &agent.asks(), path, READS);
    match answer.map_err(drop).and_then(|ran| saved(agent, ran.worked, &ran.out)) {
        Ok(Some(ours)) => (view.added, view.url) = (true, ours.url),
        Ok(None) => {}
        Err(()) => view.unclear = true,
    }
    view
}

/// This program: the desktop app and the engine both take `mcp`. An AppImage runs from a folder that goes away.
fn program() -> Option<PathBuf> {
    let image = std::env::var_os("APPIMAGE").map(PathBuf::from);
    image.or_else(|| std::env::current_exe().ok())
}

pub async fn all(port: u16) -> Agents {
    let looked = tokio::task::spawn_blocking(|| {
        let path = search_path();
        // Side by side: one can take seconds.
        std::thread::scope(|s| {
            let path = &path;
            let all = ALL.map(|agent| s.spawn(move || look(agent, path)));
            all.into_iter().filter_map(|one| one.join().ok()).collect::<Vec<_>>()
        })
    });
    let agents = looked.await.unwrap_or_default();
    Agents { can: true, url: url(port), program: program(), agents }
}

fn tell(agent: Agent, args: &[String], path: &OsString) -> Result<(), String> {
    let missing = || format!("{} is not on this computer", agent.program());
    let program = find(agent.program(), path).ok_or_else(missing)?;
    let ran = run(&program, args, path, CHANGES)?;
    if ran.worked {
        Ok(())
    } else {
        Err(last_words(&ran))
    }
}

/// All of what Claude Code has under our name, from its settings file.
fn whole_entry() -> Option<String> {
    let dirs = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).into_iter().chain(home());
    let read = |dir: PathBuf| {
        let all = std::fs::read_to_string(dir.join(".claude.json")).ok()?;
        let all: Value = serde_json::from_str(&all).ok()?;
        let ours = &all["mcpServers"][NAME];
        ours.is_object().then(|| ours.to_string())
    };
    dirs.into_iter().find_map(read)
}

fn add(
    agent: Agent,
    url: &str,
    path: &OsString,
    entry: impl FnOnce() -> Option<String>,
) -> Result<(), String> {
    let mut args = agent.adds(url);
    let before = look(agent, path);
    if before.global {
        args.push("--global".into());
    }
    if agent == OpenCode {
        return tell(agent, &args, path).map_err(|why| {
            let broken = opencode_dir().and_then(|dir| broken_settings(&dir));
            broken.map_or(why, |file| broken_words(&file))
        });
    }
    if agent != ClaudeCode || !before.added {
        return tell(agent, &args, path);
    }
    // Claude Code takes no name that it has: the old one goes first, and comes back when the new one does not work.
    let json = |e: String| words(&["mcp", "add-json", "--scope", "user", NAME, &e]);
    let back = entry().map(json).or_else(|| before.url.map(|old| agent.adds(&old)));
    tell(agent, &agent.removes().unwrap_or_default(), path)?;
    tell(agent, &args, path).inspect_err(|_| {
        if let Some(back) = &back {
            let _ = tell(agent, back, path);
        }
    })
}

/// Adds PS3Upload to an assistant or takes it out, and says how it stands then.
pub async fn change(id: &str, port: u16, adds: bool) -> Result<View, String> {
    let agent = ALL.into_iter().find(|a| a.id() == id).ok_or("PS3Upload does not know this one")?;
    let work = move || {
        let path = search_path();
        if adds {
            add(agent, &url(port), &path, whole_entry)?;
        } else {
            let args = agent.removes().ok_or("It has no command for this. Edit its settings")?;
            tell(agent, &args, &path)?;
        }
        Ok(look(agent, &path))
    };
    tokio::task::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL: &str = "http://127.0.0.1:19510/mcp";

    #[test]
    fn reads_only_our_entry() {
        let ours = |url: Option<&str>| Ok(Some(Saved { url: url.map(Into::into) }));
        let claude =
            "ps3upload:\n  Scope: User config\n  Type: http\n  URL: http://127.0.0.1:19510/mcp\n";
        assert_eq!(saved(ClaudeCode, true, claude), ours(Some(URL)));
        assert_eq!(saved(ClaudeCode, true, "ps3upload:\n  Type: stdio\n"), ours(None));
        assert_eq!(saved(ClaudeCode, false, ""), Ok(None));
        let codex = format!(r#"{{"name":"ps3upload","transport":{{"url":"{URL}"}}}}"#);
        assert_eq!(saved(Codex, true, &codex), ours(Some(URL)));
        assert_eq!(saved(Codex, true, "?"), Err(()));
        let other = r#""other":{"url":"https://x","headers":{"Authorization":"secret"}}"#;
        let one = format!(r#"{{"mcp":{{{other},"ps3upload":{{"url":"{URL}"}}}}}}"#);
        assert_eq!(saved(OpenCode, true, &one), ours(Some(URL)));
        assert_eq!(saved(OpenCode, true, &format!(r#"{{"mcp":{{{other}}}}}"#)), Ok(None));
        let two = format!(
            r#"[{{"info":{{"mcp":{{"servers":{{"ps3upload":{{"url":"http://old"}}}}}}}}}},{{"info":{{"mcp":{{"servers":{{"ps3upload":{{"url":"{URL}"}}}}}}}}}}]"#
        );
        assert_eq!(saved(OpenCode, true, &two), ours(Some(URL)));
        assert_eq!(saved(OpenCode, false, ""), Err(()));
        assert!(wants_global("2.5.1\n") && wants_global("opencode v10.0.0"));
        assert!(!wants_global("1.19.6") && !wants_global(""));
    }

    #[test]
    fn keeps_the_last_words_without_colours() {
        let err = "one\ntwo\n\u{1b}[31mthree\u{1b}[0m\nfour\n\n".into();
        assert_eq!(last_words(&Ran { worked: false, out: "x".into(), err }), "two\nthree\nfour");
        let err = "Error: Can not add\n    at Z (/$bunfs/root/a.js:16:7240)\n    at cli.mcp.add (definition) \
            (/$bunfs/root/b.js:2:352)\n    at map (native)\n";
        let ran = Ran { worked: false, out: String::new(), err: err.into() };
        assert_eq!(last_words(&ran), "Error: Can not add");
        assert!(!is_trace("at least one name is missing"));
    }

    #[test]
    fn finds_the_settings_file_with_a_mistake() {
        let good = "{\n  // a \"note\"\n  \"url\": \"http://x/*y\\\"\", /* , } */\n  \"all\": [1, 2,],\n}\n";
        assert!(is_settings(good) && is_settings("{}"));
        let bad = "\"plugin\": [\n    \"one\"\n]";
        assert!(
            !is_settings(bad)
                && !is_settings("")
                && !is_settings("{\"a\": \"")
                && !is_settings("/*")
        );
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(broken_settings(dir.path()), None);
        std::fs::write(dir.path().join("opencode.jsonc"), good).unwrap();
        assert_eq!(broken_settings(dir.path()), None);
        let file = dir.path().join("opencode.json");
        std::fs::write(&file, bad).unwrap();
        assert_eq!(broken_settings(dir.path()), Some(file));
    }

    /// Version 2 adds to the folder it runs in without `--global`; version 1 does not know the word.
    #[cfg(unix)]
    #[test]
    fn opencode_gets_the_word_it_needs() {
        for (version, global) in [("v2.6.7", true), ("1.19.6", false)] {
            let body = format!(
                r#"case "$1 $2" in
"--version ") echo "opencode {version}" ;;
"debug config") echo "{{}}" ;;
"mcp add") echo "$*" > told ;;
esac"#
            );
            let (dir, path) = pretend("opencode", &body);
            assert_eq!(look(OpenCode, &path).global, global);
            add(OpenCode, URL, &path, || None).unwrap();
            let told = std::fs::read_to_string(dir.path().join("told")).unwrap();
            assert_eq!(told.trim().ends_with(" --global"), global);
        }
    }

    /// A pretend assistant that keeps what it is given in files.
    #[cfg(unix)]
    fn pretend(name: &str, body: &str) -> (tempfile::TempDir, OsString) {
        let dir = tempfile::tempdir().unwrap();
        let text = format!("#!/bin/sh\ncd '{}'\n{body}\n", dir.path().display());
        // Written by another program: this one must not have it open when it is run.
        let write = r#"printf '%s' "$2" > "$1" && chmod 755 "$1""#;
        let file = dir.path().join(name);
        let done = Command::new("/bin/sh").args(["-c", write, "sh"]).arg(&file).arg(text).status();
        assert!(done.unwrap().success());
        let path = std::env::join_paths([dir.path()]).unwrap();
        (dir, path)
    }

    #[cfg(unix)]
    #[test]
    fn adds_and_takes_out() {
        let body = r#"case "$1 $2" in
"mcp get") [ -f url ] || exit 1; read -r u < url; echo "{\"transport\":{\"url\":\"$u\"}}" ;;
"mcp add") echo "$5" > url ;;
"mcp remove") /bin/rm url ;;
esac"#;
        let (_dir, path) = pretend("codex", body);
        let before = look(Codex, &path);
        assert!(before.found && !before.added && before.can_remove);
        add(Codex, URL, &path, || None).unwrap();
        assert_eq!(look(Codex, &path).url.as_deref(), Some(URL));
        tell(Codex, &Codex.removes().unwrap(), &path).unwrap();
        assert!(!look(Codex, &path).added);
        assert!(!look(ClaudeCode, &path).found);
        assert!(add(OpenCode, URL, &path, || None).is_err());
    }

    /// It takes no name that it has, so the old one is taken out first.
    #[cfg(unix)]
    #[test]
    fn a_change_that_fails_leaves_the_old_one() {
        let body = r#"case "$1 $2" in
"mcp get") [ -f gone ] && [ ! -f back ] && exit 1; echo "  Type: stdio" ;;
"mcp remove") : > gone ;;
"mcp add") echo "no such address" >&2; exit 1 ;;
"mcp add-json") printf '%s' "$6" > back ;;
esac"#;
        let (dir, path) = pretend("claude", body);
        let entry = r#"{"type":"stdio","command":"/x y","args":["mcp"]}"#;
        let why = add(ClaudeCode, URL, &path, || Some(entry.into())).unwrap_err();
        assert_eq!(why, "no such address");
        assert_eq!(std::fs::read_to_string(dir.path().join("back")).unwrap(), entry);
        assert!(look(ClaudeCode, &path).added);
    }

    #[cfg(unix)]
    #[test]
    fn one_that_hangs_is_stopped() {
        let (dir, path) = pretend("slow", "/bin/sleep 20");
        let start = Instant::now();
        assert!(run(&dir.path().join("slow"), &[], &path, Duration::from_millis(200)).is_err());
        assert!(start.elapsed() < Duration::from_secs(8));
    }
}
