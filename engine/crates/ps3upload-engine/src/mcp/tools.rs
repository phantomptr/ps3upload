//! What assistants can do. Nearly every tool is one call of the engine's own API, so its rules hold here too.
//! The texts are for the assistant: what the tool does, what it needs, and when the person has to be asked.

use axum::http::Method;
use serde_json::{json, Map, Value};

use super::routes::{
    self, may, need,
    Does::{self, *},
    Field,
    Kind::*,
    CLOCK_FIELDS,
};

/// What a tool leads to.
pub enum Plan {
    /// One call of the API; a path without `/api`.
    Ask(Method, String, Option<Value>),
    /// The same, and only the transfers of this PS3, or those that are not over.
    Transfers(Option<String>, bool),
    /// Several calls, one after the other.
    Each(Vec<(Method, String, Value)>),
    /// Asks until it is over, or for so many seconds.
    Wait(Over, u64),
    Health(String),
    /// Known here.
    Say(Value),
}

/// What is waited for.
pub enum Over {
    /// This transfer; without one, all that are not over now.
    Transfers(Option<String>),
    /// Something with a `state` at this address.
    Work(&'static str),
}

pub struct Tool {
    /// The app's screen for the same things: the MCP & API screen sorts by it.
    pub group: &'static str,
    pub name: &'static str,
    pub title: &'static str,
    pub does: Does,
    pub about: &'static str,
    pub takes: &'static [Field],
    pub run: fn(&Args) -> Result<Plan, String>,
}

pub struct Args(pub Map<String, Value>);

impl Args {
    pub fn maybe(&self, name: &str) -> Option<&str> {
        self.0.get(name).and_then(Value::as_str).filter(|t| !t.trim().is_empty())
    }

    pub fn text(&self, name: &str) -> &str {
        self.maybe(name).unwrap_or_default()
    }

    pub fn flag(&self, name: &str) -> bool {
        self.0.get(name).and_then(Value::as_bool).unwrap_or(false)
    }

    fn any(&self, name: &str) -> Option<&Value> {
        self.0.get(name).filter(|v| !v.is_null())
    }

    /// An address of the PS3 the call names.
    fn at(&self, what: &str) -> String {
        format!("/consoles/{}{what}", segment(self.text("console")))
    }

    /// Of the parameters, those that were given.
    fn body(&self, names: &[&str]) -> Value {
        let given = names.iter().filter_map(|n| Some((n.to_string(), self.any(n)?.clone())));
        Value::Object(given.collect())
    }

    fn seconds(&self) -> u64 {
        self.any("wait_seconds").and_then(Value::as_u64).unwrap_or(0)
    }
}

/// One part of an address, so that nothing in it can lead anywhere else.
pub fn segment(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'_' | b'-' => (b as char).to_string(),
            b => format!("%{b:02X}"),
        })
        .collect()
}

pub fn with_query<'a>(path: String, query: impl IntoIterator<Item = (&'a str, String)>) -> String {
    let query = query.into_iter().map(|(name, v)| format!("{}={}", segment(name), segment(&v)));
    let query: Vec<_> = query.collect();
    if query.is_empty() {
        path
    } else {
        format!("{path}?{}", query.join("&"))
    }
}

fn get(path: impl Into<String>) -> Result<Plan, String> {
    Ok(Plan::Ask(Method::GET, path.into(), None))
}

fn post(path: impl Into<String>, body: Value) -> Result<Plan, String> {
    Ok(Plan::Ask(Method::POST, path.into(), Some(body)))
}

fn end(path: impl Into<String>) -> Result<Plan, String> {
    Ok(Plan::Ask(Method::DELETE, path.into(), None))
}

fn at_path(a: &Args, what: &str) -> Result<Plan, String> {
    get(with_query(a.at(what), [("path", a.text("path").to_string())]))
}

fn work(a: &Args, path: &'static str) -> Result<Plan, String> {
    Ok(Plan::Wait(Over::Work(path), a.seconds()))
}

const CONSOLE: Field = need("console", Text, "The PS3's id, from consoles_list");
/// Longer than most assistants wait for one answer.
const LONGEST: u64 = 600;
const WAIT: Field = may("wait_seconds", Number(0, LONGEST), "Wait up to so long for the end. 0 when left out: answer at once. Stay below what your own app waits for an answer, often 60");

#[rustfmt::skip]
pub const TOOLS: &[Tool] = &[
    // ---- which PS3
    Tool { group: "connection", name: "consoles_list", title: "List the PS3s", does: Reads,
        about: "The PS3s on the list, with their ids, names and addresses. Every other tool wants such an id as `console`.",
        takes: &[], run: |_| get("/consoles") },
    Tool { group: "connection", name: "consoles_find", title: "Look for PS3s", does: Reads,
        about: "Looks for PS3s on this computer's networks. Takes some seconds. console_add puts one on the list.",
        takes: &[], run: |_| post("/discover", json!({})) },
    Tool { group: "connection", name: "console_add", title: "Add a PS3", does: Changes,
        about: "Puts a PS3 on the list and answers with its id. If it has a password for webMAN's FTP, the user enters that in the app.",
        takes: &[need("host", Text, "Its address, like 192.168.1.50"), may("name", Text, "A name for it")],
        run: |a| post("/consoles", a.body(&["host", "name"])) },
    Tool { group: "connection", name: "console_change", title: "Change a PS3's name or address", does: Changes,
        about: "Changes the name or the address of a PS3 on the list.",
        takes: &[CONSOLE, may("name", Text, "Its new name"), may("host", Text, "Its new address")],
        run: |a| Ok(Plan::Ask(Method::PATCH, a.at(""), Some(a.body(&["name", "host"])))) },
    Tool { group: "connection", name: "console_remove", title: "Take a PS3 off the list", does: Loses,
        about: "Takes a PS3 off PS3Upload's list. Nothing changes on the PS3. Refused while it has transfers that are not over. Ask the user first.",
        takes: &[CONSOLE], run: |a| end(a.at("")) },
    Tool { group: "connection", name: "console_status", title: "How a PS3 is", does: Reads,
        about: "Whether the PS3 answers, its temperatures and fan, its drives and their free space in bytes, and what runs on it: `running.state` is menu, game or busy.",
        takes: &[CONSOLE], run: |a| get(a.at("/status")) },

    // ---- files
    Tool { group: "files", name: "files_list", title: "List a folder on the PS3", does: Reads,
        about: "What is in a folder on the PS3: names, sizes, times. `can_change` says whether PS3Upload agrees to delete or rename something.",
        takes: &[CONSOLE, may("path", Text, "The folder, like /dev_hdd0/packages. The drives when left out")],
        run: |a| get(with_query(a.at("/files"), a.maybe("path").map(|p| ("path", p.to_string())))) },
    Tool { group: "files", name: "folder_size", title: "Size of a folder on the PS3", does: Reads,
        about: "How many bytes, files and folders are in a folder on the PS3. A large game takes some seconds.",
        takes: &[CONSOLE, need("path", Text, "The folder, like /dev_hdd0/game/BLES01234")],
        run: |a| at_path(a, "/size") },
    Tool { group: "files", name: "files_make_folder", title: "Make a folder on the PS3", does: Changes,
        about: "Makes a folder on the PS3.",
        takes: &[CONSOLE, need("path", Text, "The new folder")],
        run: |a| post(a.at("/mkdir"), a.body(&["path"])) },
    Tool { group: "files", name: "files_rename", title: "Rename or move on one drive", does: Changes,
        about: "Renames or moves something within one drive of the PS3, at once. Never over something that is there. For another drive: copy_on_ps3.",
        takes: &[CONSOLE, need("from", Text, "What, on the PS3"), need("to", Text, "Its new path")],
        run: |a| post(a.at("/rename"), a.body(&["from", "to"])) },
    Tool { group: "files", name: "files_delete", title: "Delete from the PS3", does: Loses,
        about: "Deletes a file, or a folder with everything in it, from the PS3 for good. There is no way back: say exactly what goes, and wait for the user's yes.",
        takes: &[CONSOLE, need("path", Text, "What to delete")],
        run: |a| post(a.at("/delete"), a.body(&["path"])) },
    Tool { group: "files", name: "copy_on_ps3", title: "Copy or move on the PS3", does: Loses,
        about: "Copies or moves a file or folder on the PS3 itself, for example to a USB drive. Files with the same names there are replaced: look with files_list and ask the user when there are some, and always before a move. Starts a transfer; transfers_wait follows it.",
        takes: &[CONSOLE, need("path", Text, "What, on the PS3"), need("into", Text, "The folder on the PS3 it goes into, like /dev_usb000/games"), may("move", Flag, "Delete the original once all of it was copied and compared")],
        run: |a| post("/transfers", json!({ "kind": "copy", "console": a.text("console"), "source": a.text("path"), "into": a.text("into"), "options": { "moves": a.flag("move") } })) },
    Tool { group: "files", name: "fetch", title: "Copy from the PS3 to this computer", does: Changes,
        about: "Copies a file or folder of the PS3 into a folder on this computer, under a new name when there is one like it. Starts a transfer; transfers_wait follows it.",
        takes: &[CONSOLE, need("path", Text, "What, on the PS3"), need("into_here", Text, "The full path of a folder on this computer")],
        run: |a| post("/transfers", json!({ "kind": "download", "console": a.text("console"), "source": a.text("path"), "into": a.text("into_here") })) },
    Tool { group: "files", name: "files_here", title: "List a folder on this computer", does: Reads,
        about: "What is in a folder on the computer the engine runs on.",
        takes: &[may("path_here", Text, "The folder. The home folder when left out")],
        run: |a| get(with_query("/local".into(), a.maybe("path_here").map(|p| ("path", p.to_string())))) },
    Tool { group: "files", name: "places_here", title: "Usual folders on this computer", does: Reads,
        about: "Where files usually are on this computer: home, desktop, downloads, and its drives.",
        takes: &[], run: |_| get("/places") },
    Tool { group: "files", name: "size_here", title: "Size of files on this computer", does: Reads,
        about: "How much some files and folders of this computer come to. With `bytes_per_second` from console_speed: how long sending them takes.",
        takes: &[need("paths_here", Texts, "Full paths")],
        run: |a| post("/local/size", json!({ "paths": a.any("paths_here") })) },

    // ---- sending and installing
    Tool { group: "send", name: "send", title: "Send to the PS3", does: Loses,
        about: "Sends a file or folder of this computer into a folder on the PS3. Files with the same names there are replaced: look with files_list first and ask the user when there are some, and before you install. Packages go to /dev_hdd0/packages, disc images where disc_image_check says. Starts a transfer; transfers_wait follows it.",
        takes: &[CONSOLE, need("path_here", Text, "The full path of the file or folder"), need("into", Text, "The folder on the PS3, like /dev_hdd0/packages"), may("install", Flag, "Install it: only for one .pkg file"), may("verify", Flag, "Read everything back and compare"), may("skip_same_size", Flag, "Leave files that are there with the same size")],
        run: |a| {
            let existing = if a.flag("skip_same_size") { "skip_same_size" } else { "replace" };
            let options = json!({ "existing": existing, "verify": a.flag("verify"), "install": a.flag("install") });
            post("/transfers", json!({ "kind": "upload", "console": a.text("console"), "source": a.text("path_here"), "into": a.text("into"), "options": options }))
        } },
    Tool { group: "send", name: "install_on_ps3", title: "Install a package that is on the PS3", does: Loses,
        about: "Installs a .pkg that is on the PS3 already. Works only where webMAN MOD answers and PS3Upload does not; else the user installs it in the PS3's Package Manager, or `send` with `install` sends it from this computer. Ask the user first.",
        takes: &[CONSOLE, need("path", Text, "The .pkg on the PS3")],
        run: |a| post(a.at("/install"), a.body(&["path"])) },
    Tool { group: "send", name: "unpack_start", title: "Unpack an archive or get a link", does: Changes,
        about: "Unpacks a .zip or .7z on this computer, or gets the file at a link first. Give one of the two. unpack_status says when it is done and in which folder it is; send what is in there, then unpack_end.",
        takes: &[may("path_here", Text, "The archive, a full path"), may("link", Text, "The address of a file")],
        run: |a| match (a.maybe("path_here"), a.maybe("link")) {
            (Some(path), None) => post("/unpack", json!({ "path": path })),
            (None, Some(link)) => post("/unpack", json!({ "link": link })),
            _ => Err("unpack_start needs one of \"path_here\" and \"link\"".into()),
        } },
    Tool { group: "send", name: "unpack_status", title: "How unpacking goes", does: Reads,
        about: "How far unpack_start is, and once it is done the `folder` with what came out.",
        takes: &[WAIT], run: |a| work(a, "/unpack") },
    Tool { group: "send", name: "unpack_end", title: "Stop unpacking, or let go", does: Changes,
        about: "Stops unpacking, or removes the unpacked copy from this computer. Files that a transfer still needs stay, and the archive always does.",
        takes: &[], run: |_| end("/unpack") },

    // ---- transfers
    Tool { group: "activity", name: "transfers_list", title: "List transfers", does: Reads,
        about: "The transfers: how far they are, and why one stopped (`message`). One runs at a time; the others wait.",
        takes: &[may("console", Text, "Only those of this PS3, by its id"), may("open", Flag, "Only those that are not over")],
        run: |a| Ok(Plan::Transfers(a.maybe("console").map(Into::into), a.flag("open"))) },
    Tool { group: "activity", name: "transfers_wait", title: "Wait for a transfer", does: Reads,
        about: "Waits until a transfer is over or paused. `finished` false: it still runs, call again. A failed one is over too: read its `message`, and tell the user before you start it again.",
        takes: &[may("transfer", Text, "Its id. All that are not over when left out"), may("wait_seconds", Number(0, LONGEST), "How long at most. 30 when left out. Stay below what your own app waits for an answer, often 60")],
        run: |a| {
            let seconds = a.any("wait_seconds").and_then(Value::as_u64).unwrap_or(30);
            Ok(Plan::Wait(Over::Transfers(a.maybe("transfer").map(Into::into)), seconds))
        } },
    Tool { group: "activity", name: "transfer_control", title: "Pause, go on, cancel, send next", does: Changes,
        about: "Pauses a transfer, goes on with a paused or failed one from where it was, cancels it, or with `first` lets one that waits go before the others. Cancelling is for good.",
        takes: &[need("transfer", Text, "Its id"), need("action", One(&["pause", "resume", "cancel", "first"]), "What to do")],
        run: |a| post(format!("/transfers/{}/{}", segment(a.text("transfer")), a.text("action")), json!({})) },
    Tool { group: "activity", name: "transfers_pace", title: "Limit how fast transfers are", does: Changes,
        about: "How fast transfers may be at most, so that others can use the network too. 0: as fast as it goes.",
        takes: &[need("bytes_per_second", Number(0, 1_000_000_000), "At most so much")],
        run: |a| post("/pace", json!({ "limit": a.any("bytes_per_second") })) },
    Tool { group: "activity", name: "off_when_done", title: "Turn the PS3 off when all is sent", does: Loses,
        about: "Turns the PS3 off a minute after the last transfer that waits now, this one time, not under a game. Ask the user first. PS3Upload cannot turn a PS3 on.",
        takes: &[CONSOLE, need("on", Flag, "Yes or no")],
        run: |a| post(a.at("/off-when-done"), a.body(&["on"])) },
    Tool { group: "games", name: "game_check", title: "Why a game does not start", does: Reads,
        about: "Looks at a game's program, the system software it needs, encryption and missing parts of a disc image, and room on the drive. `bad` is what to repair.",
        takes: &[CONSOLE, need("path", Text, "The game's folder or disc image, as in games_list")],
        run: |a| get(format!("{}?path={}", a.at("/game/check"), segment(a.text("path")))) },
    Tool { group: "games", name: "games_played", title: "What was played", does: Reads,
        about: "The games that ran while PS3Upload was there to see it, the last played first: seconds in all, how many times, and when last.",
        takes: &[CONSOLE], run: |a| get(a.at("/played")) },
    Tool { group: "activity", name: "speed_test", title: "Measure the way to the PS3", does: Changes,
        about: "Sends 24 MB to the PS3, gets them back and deletes them: how fast both ways are, in bytes per second, and how long an answer takes. Not while a transfer or a game runs.",
        takes: &[CONSOLE], run: |a| post(a.at("/speed"), json!({})) },
    Tool { group: "files", name: "files_find", title: "Find files by name", does: Reads,
        about: "Files and folders on the PS3 whose name has all the words, at most 300. `whole` false: there is more, begin in a folder.",
        takes: &[CONSOLE, need("words", Text, "What the name has in it"), may("path", Text, "Where to begin. /dev_hdd0 when left out")],
        run: |a| get(format!("{}?words={}&path={}", a.at("/find"), segment(a.text("words")), segment(a.maybe("path").unwrap_or("/dev_hdd0")))) },
    Tool { group: "activity", name: "transfer_forget", title: "Take a transfer off the list", does: Changes,
        about: "Takes a transfer that is over off the list. No file is deleted.",
        takes: &[need("transfer", Text, "Its id")],
        run: |a| end(format!("/transfers/{}", segment(a.text("transfer")))) },
    Tool { group: "activity", name: "console_speed", title: "How fast a PS3 takes files", does: Reads,
        about: "How fast this PS3 took large files so far, in bytes per second. null before the first one.",
        takes: &[CONSOLE], run: |a| get(a.at("/speed")) },

    // ---- games
    Tool { group: "games", name: "games_list", title: "List games", does: Reads,
        about: "The games, apps and their data on the PS3's internal drive, with titles, IDs and versions. Disc images: discs_list.",
        takes: &[CONSOLE], run: |a| get(a.at("/games")) },
    Tool { group: "games", name: "game_details", title: "One game", does: Reads,
        about: "A game's version, the system software it needs, and whether it can be started. folder_size says how much room it takes.",
        takes: &[CONSOLE, need("path", Text, "The game's folder, from games_list")],
        run: |a| at_path(a, "/game") },
    Tool { group: "games", name: "picture", title: "Picture of a game, save or photo", does: Reads,
        about: "The picture of a game or save, or a photo of the PS3.",
        takes: &[CONSOLE, need("path", Text, "Its path, from games_list, saves_list or photos_list"), may("large", Flag, "A game's large picture, the one behind the PS3's menu")],
        run: |a| get(with_query(a.at("/picture"), [("path", a.text("path").to_string()), ("large", a.flag("large").to_string())])) },
    Tool { group: "games", name: "game_start", title: "Start a game", does: Changes,
        about: "Starts a game or a disc image on the PS3's TV. Only when the user wants to play now, and only when nothing is open: `running.state` in console_status must be menu. Then leave the PS3 alone for some seconds.",
        takes: &[CONSOLE, may("path", Text, "The game's folder or image, from games_list or discs_list. What is in the drive when left out")],
        run: |a| post(a.at("/start"), a.body(&["path"])) },
    Tool { group: "games", name: "game_close", title: "Close the game that runs", does: Loses,
        about: "Closes the game that runs on the PS3. What was not saved in it is lost: ask the user first. With `id` only that game is closed, not one that was started since.",
        takes: &[CONSOLE, may("id", Text, "The game's ID, from `running` in console_status")],
        run: |a| post(a.at("/close"), a.body(&["id"])) },
    Tool { group: "games", name: "game_updates", title: "Look for updates of a game", does: Reads,
        about: "The updates of a game that are newer than what the PS3 has. Asks Sony's server.",
        takes: &[CONSOLE, need("id", Text, "The game's ID, like BLES01234")],
        run: |a| get(with_query(a.at("/updates"), [("title", a.text("id").to_string())])) },
    Tool { group: "games", name: "game_updates_install", title: "Install a game's updates", does: Loses,
        about: "Gets a game's newer updates from Sony's server and installs them, oldest first. Look with game_updates and ask the user first. game_updates_status follows it; then the installs are transfers.",
        takes: &[CONSOLE, need("id", Text, "The game's ID, like BLES01234"), need("name", Text, "The game's name")],
        run: |a| post(a.at("/updates"), json!({ "title": a.text("id"), "name": a.text("name") })) },
    Tool { group: "games", name: "game_updates_status", title: "How getting updates goes", does: Reads,
        about: "How far game_updates_install is.",
        takes: &[WAIT], run: |a| work(a, "/updates") },
    Tool { group: "games", name: "game_updates_stop", title: "Stop getting updates", does: Changes,
        about: "Stops getting a game's updates, or forgets what ended.",
        takes: &[], run: |_| end("/updates") },
    Tool { group: "games", name: "game_folder_check", title: "Look at a disc game's folder here", does: Reads,
        about: "What the folder of a disc game on this computer is (one with PS3_GAME in it): title, ID, size, extras such as updates, and whether it can start from the PS3's Game menu (`eboot_home_ready`, else it needs an extra with `has_eboot`).",
        takes: &[need("path_here", Text, "The folder, a full path")],
        run: |a| post("/game-folders/inspect", json!({ "path": a.text("path_here") })) },
    Tool { group: "games", name: "game_folder_send", title: "Copy a disc game to the PS3", does: Loses,
        about: "Copies such a folder into the PS3's Game menu, then installs the extras you name. Check it with game_folder_check and ask the user first. When the PS3 has the game already it is refused; with `replace` its files are replaced. Starts transfers.",
        takes: &[CONSOLE, need("path_here", Text, "The folder, a full path"), may("extras", Texts, "The `rel` of extras from game_folder_check"), may("replace", Flag, "Also when the PS3 has this game")],
        run: |a| {
            let mut body = a.body(&["console", "extras", "replace"]);
            body["path"] = a.text("path_here").into();
            post("/game-folders/import", body)
        } },
    Tool { group: "games", name: "game_package_make", title: "Make a disc image or .pkg of a disc game", does: Changes,
        about: "Makes a disc image (`image`) or a .pkg of a disc game's folder, on this computer. A game whose program only starts from a disc (`eboot_home_ready` is false) needs the image; disc_image_check says where on the PS3 it belongs. game_package_status follows it.",
        takes: &[need("path_here", Text, "The folder, a full path"), may("image", Flag, "A disc image (.iso)"), may("into_here", Text, "The folder for the file. Beside the game when left out")],
        run: |a| {
            let mut body = a.body(&["image"]);
            body["path"] = a.text("path_here").into();
            if let Some(into) = a.maybe("into_here") {
                body["out_dir"] = into.into();
            }
            post("/game-folders/package", body)
        } },
    Tool { group: "games", name: "game_package_status", title: "How making the image or .pkg goes", does: Reads,
        about: "How far game_package_make is, and where the file is once it is done.",
        takes: &[WAIT], run: |a| work(a, "/game-folders/package") },
    Tool { group: "games", name: "game_package_stop", title: "Stop making the image or .pkg", does: Changes,
        about: "Stops making the image or .pkg, or forgets the one that is done. A finished file stays.",
        takes: &[], run: |_| end("/game-folders/package") },

    // ---- discs
    Tool { group: "games", name: "discs_list", title: "List disc images", does: Reads,
        about: "The disc images on the PS3's drives.",
        takes: &[CONSOLE], run: |a| get(a.at("/discs")) },
    Tool { group: "games", name: "disc_details", title: "One disc image", does: Reads,
        about: "What a disc image on the PS3 is: its system, ID, title, and whether it is still encrypted, which the PS3 cannot start.",
        takes: &[CONSOLE, need("path", Text, "The image, from discs_list"), may("size", Number(0, u64::MAX), "Its `size` from there"), may("modified", Text, "Its `modified` from there")],
        run: |a| {
            let size = a.any("size").and_then(Value::as_u64).unwrap_or(0);
            get(with_query(a.at("/disc"), [("path", a.text("path").to_string()), ("size", size.to_string()), ("at", a.text("modified").to_string())]))
        } },
    Tool { group: "games", name: "disc_load", title: "Put a disc image in, or take it out", does: Changes,
        about: "Puts a disc image into the PS3's drive, or takes it out. The PS3 may start it by itself at once (a real one did), so ask the user first when nobody should be surprised. Otherwise game_start without a path starts it.",
        takes: &[CONSOLE, may("path", Text, "The image, from discs_list. Left out: the one in the drive is taken out")],
        run: |a| post(a.at("/disc"), a.body(&["path"])) },
    Tool { group: "games", name: "disc_image_check", title: "Look at a disc image here", does: Reads,
        about: "What a disc image on this computer is, and in which `folder` of a drive of the PS3 it belongs.",
        takes: &[need("path_here", Text, "The image, a full path")],
        run: |a| post("/disc-images/inspect", json!({ "path": a.text("path_here") })) },

    // ---- saves
    Tool { group: "saves", name: "saves_list", title: "List saves", does: Reads,
        about: "The saves on the PS3, by user.",
        takes: &[CONSOLE], run: |a| get(a.at("/saves")) },
    Tool { group: "saves", name: "saves_back_up", title: "Back saves up", does: Changes,
        about: "Copies saves into a folder on this computer, each into a new folder of its own. The PS3 is only read. Starts one transfer for each; transfers_wait follows them.",
        takes: &[CONSOLE, need("paths", Texts, "The saves' paths, from saves_list"), need("into_here", Text, "A folder on this computer, a full path")],
        run: |a| {
            let paths = a.any("paths").and_then(Value::as_array).cloned().unwrap_or_default();
            if paths.is_empty() || !paths.iter().all(|p| p.as_str().is_some_and(is_save)) {
                return Err("saves_back_up needs paths as saves_list has them, like /dev_hdd0/home/00000001/savedata/BLES01234-SAVE".into());
            }
            let one = |path| (Method::POST, "/transfers".to_string(), json!({ "kind": "download", "console": a.text("console"), "source": path, "into": a.text("into_here") }));
            Ok(Plan::Each(paths.into_iter().map(one).collect()))
        } },
    Tool { group: "saves", name: "save_restore", title: "Put a backup of a save back", does: Loses,
        about: "Puts a backup of a save back in place of the one on the PS3, which is moved aside and not deleted. Ask the user first: the game goes on from the older state. The game must not run. Starts a transfer.",
        takes: &[CONSOLE, need("backup_here", Text, "The backup's folder on this computer, the one with PARAM.SFO in it"), need("user", Text, "The user's number, from `users` in saves_list")],
        run: |a| post(a.at("/saves/restore"), json!({ "source": a.text("backup_here"), "user": a.text("user") })) },
    Tool { group: "saves", name: "saves_auto", title: "Whether saves are backed up by themselves", does: Reads,
        about: "The folder that saves are backed up to by themselves, when that looked last, and what was wrong. null: it is off.",
        takes: &[CONSOLE], run: |a| get(a.at("/saves/auto")) },
    Tool { group: "saves", name: "saves_auto_set", title: "Back saves up by itself, or not", does: Changes,
        about: "Turns on that PS3Upload copies saves that changed into a folder of this computer now and then, keeping the newest 10 of each, or turns it off. Backups that are there stay.",
        takes: &[CONSOLE, may("into_here", Text, "The folder, a full path. Left out: off")],
        run: |a| post(a.at("/saves/auto"), json!({ "folder": a.maybe("into_here") })) },

    // ---- photos, tidying up
    Tool { group: "photos", name: "photos_list", title: "List photos and videos", does: Reads,
        about: "The photos and videos on the PS3. `picture` shows a photo, `fetch` copies one here.",
        takes: &[CONSOLE], run: |a| get(a.at("/media")) },
    Tool { group: "storage", name: "leftovers_list", title: "What is not needed any more", does: Reads,
        about: "What takes room on the PS3 and is not needed any more: packages that were sent, parts of transfers, saves that a backup took the place of (`save`: the user may still want those), copies of the settings from pairing.",
        takes: &[CONSOLE], run: |a| get(a.at("/leftovers")) },
    Tool { group: "storage", name: "leftovers_remove", title: "Tidy up", does: Loses,
        about: "Deletes some of what leftovers_list has, for good. Show the user what goes and how large it is, and wait for a yes.",
        takes: &[CONSOLE, need("paths", Texts, "Paths from leftovers_list")],
        run: |a| post(a.at("/leftovers"), a.body(&["paths"])) },

    // ---- the PS3 itself
    Tool { group: "console", name: "message", title: "Show a message on the TV", does: Changes,
        about: "Shows a short message on the PS3's TV.",
        takes: &[CONSOLE, need("text", Text, "At most 150 characters")],
        run: |a| post(a.at("/notify"), json!({ "message": a.text("text") })) },
    Tool { group: "console", name: "fan", title: "Set the fan", does: Changes,
        about: "Who looks after the PS3's fan. auto: the PS3 itself, quiet but warmer. quiet, balanced or cool: smart, about 70, 65 or 60 °C, the usual choice when it gets too warm. 60, 65, 70 or 75: always kept below that many degrees. Lower is louder. Needs custom firmware with a recent Cobra. All but auto also make PS3Upload start with the PS3, so that it holds after a restart; `fan` in console_status says how it is.",
        takes: &[CONSOLE, need("choice", One(&crate::care::FAN_CHOICES), "Who or how warm")],
        run: |a| post(a.at("/fan"), a.body(&["choice"])) },
    Tool { group: "console", name: "clock", title: "Set the clock", does: Changes,
        about: "Sets the PS3's clock to the user's time, and says who looks after it: `keep` while PS3Upload runs here, `itself` for a PS3 with an empty battery that loses the time at every power cut. `clock` in console_status says how it is.",
        takes: &[CONSOLE, CLOCK_FIELDS[0], CLOCK_FIELDS[1], CLOCK_FIELDS[2], CLOCK_FIELDS[3]],
        run: |a| post(a.at("/clock"), a.body(&["set", "keep", "itself", "zone"])) },
    Tool { group: "console", name: "power", title: "Restart or turn off", does: Loses,
        about: "Restarts the PS3 or turns it off. What is open on it is closed without saving: ask the user first. PS3Upload cannot turn a PS3 on. After a restart wait a minute, and the user may have to open PS3Upload there again.",
        takes: &[CONSOLE, need("action", One(&["restart", "shutdown"]), "What to do")],
        run: |a| post(a.at("/power"), a.body(&["action"])) },
    Tool { group: "console", name: "start_with_ps3", title: "Start PS3Upload with the PS3", does: Changes,
        about: "Whether PS3Upload starts by itself when the PS3 does. `starts_with_ps3` in console_status says how it is now.",
        takes: &[CONSOLE, need("on", Flag, "Yes or no")],
        run: |a| post(a.at("/boot"), a.body(&["on"])) },
    Tool { group: "payloads", name: "plugin_run", title: "Run a plugin on the PS3", does: Loses,
        about: "Runs a plugin (.sprx) of this computer on the PS3, in place of the one that was run before. A bad one can freeze the PS3 until somebody restarts it by hand: only one the user chose and trusts, after their yes.",
        takes: &[CONSOLE, need("path_here", Text, "The full path of the .sprx file")],
        run: |a| post(a.at("/run"), json!({ "path": a.text("path_here") })) },
    Tool { group: "payloads", name: "plugin_stop", title: "Stop the plugin", does: Changes,
        about: "Stops the plugin that plugin_run started.",
        takes: &[CONSOLE], run: |a| post(a.at("/run"), json!({ "path": null })) },

    // ---- looking for what is wrong
    Tool { group: "health", name: "console_health", title: "Is the PS3 all right?", does: Reads,
        about: "Looks at a PS3 as the app's Health screen does: temperature, free space, clock, leftovers, backups of saves. Every finding says how bad it is and what to do.",
        takes: &[CONSOLE], run: |a| Ok(Plan::Health(a.at(""))) },
    Tool { group: "bug-report", name: "engine_info", title: "Version", does: Reads,
        about: "The engine's version, and the versions of the programs for the PS3 it has with it.",
        takes: &[], run: |_| get("/version") },
    Tool { group: "bug-report", name: "engine_log", title: "What happened last", does: Reads,
        about: "The engine's log: what was sent, started and refused, and why. Without addresses, passwords and keys.",
        takes: &[may("lines", Number(1, 1000), "How many, 200 when left out")],
        run: |a| get(with_query("/log".into(), a.any("lines").map(|n| ("lines", n.to_string())))) },
    Tool { group: "bug-report", name: "bug_report", title: "Save a bug report", does: Changes,
        about: "Saves a bug report into the Downloads folder of this computer and says where. It is not sent anywhere: the user decides who gets it.",
        takes: &[], run: |_| post("/report", json!({})) },

    // ---- everything else
    Tool { group: "mcp", name: "api_catalog", title: "Find an address of the API", does: Reads,
        about: "The addresses of the engine's API, for what no tool does. Every word of `search` must be in the address or its description.",
        takes: &[may("search", Text, "Words, like `saves backed`. All addresses when left out"), may("method", One(METHODS), "Only this method")],
        run: |a| {
            let found = routes::search(a.text("search"), a.maybe("method"));
            let found = found.into_iter().filter(|r| r.closed.is_none());
            let one = |r: &routes::Route| json!({ "method": r.method, "path": format!("/api{}", r.path), "about": r.about, "does": r.does });
            Ok(Plan::Say(json!({ "routes": found.map(one).collect::<Vec<_>>() })))
        } },
    Tool { group: "mcp", name: "api_describe", title: "Describe an address of the API", does: Reads,
        about: "What one address of the API takes and answers. Read this before api_request: do not guess a parameter.",
        takes: &[may("method", One(METHODS), "GET when left out"), need("path", Text, "As api_catalog has it, like /api/consoles/{id}/games")],
        run: |a| {
            let route = route_of(a)?;
            Ok(Plan::Say(json!({ "method": route.method, "path": format!("/api{}", route.path), "operation": routes::describe(route) })))
        } },
    Tool { group: "mcp", name: "api_request", title: "Call the API", does: Loses,
        about: "Calls an address of the engine's API that no tool covers. api_catalog finds it, api_describe says what it takes and what it does. Unless it `reads`, ask the user first.",
        takes: &[may("method", One(METHODS), "GET when left out"), need("path", Text, "Like /api/consoles/18f/games, without a query"), may("query", Object, "Its query: names with a text, number, true or false"), may("body", Object, "Its JSON body")],
        run: request },
];

const METHODS: &[&str] = &["GET", "POST", "PUT", "PATCH", "DELETE"];

/// `/dev_hdd0/home/<user>/savedata/<save>`.
fn is_save(path: &str) -> bool {
    let parts: Vec<_> = path.split('/').collect();
    matches!(parts[..], ["", "dev_hdd0", "home", user, "savedata", save] if !user.is_empty() && !save.is_empty())
}

/// The route that an `api_...` call names.
pub fn route_of(a: &Args) -> Result<&'static routes::Route, String> {
    let method = a.maybe("method").unwrap_or("GET");
    let path = a.text("path").trim();
    let Some(inside) = path.strip_prefix("/api").filter(|p| p.starts_with('/')) else {
        return Err(format!("`path` starts with /api/, and this is {path}"));
    };
    if path.contains(['?', '#']) {
        return Err("The query goes into `query`, not into `path`".into());
    }
    routes::find(method, inside)
        .ok_or_else(|| format!("There is no {method} {path}. api_catalog has all addresses"))
}

fn request(a: &Args) -> Result<Plan, String> {
    let route = route_of(a)?;
    if a.text("path").contains('{') {
        return Err("Put real values in place of the {names} in `path`".into());
    }
    let given = |name| a.any(name).and_then(Value::as_object).cloned().unwrap_or_default();
    let (query, body) = (given("query"), given("body"));
    check(&format!("{} {}, in its query,", route.method, route.path), route.query, &query, true)?;
    check(&format!("{} {}, in its body,", route.method, route.path), route.body, &body, false)?;
    let query = query.into_iter().map(|(name, value)| {
        let text = value.as_str().map_or_else(|| value.to_string(), Into::into);
        (name, text)
    });
    let query: Vec<_> = query.collect();
    let inside = a.text("path").trim().trim_start_matches("/api").to_string();
    let path = with_query(inside, query.iter().map(|(n, v)| (n.as_str(), v.clone())));
    let method = Method::from_bytes(route.method.as_bytes()).map_err(|e| e.to_string())?;
    let body = (route.method != "GET").then_some(Value::Object(body));
    Ok(Plan::Ask(method, path, body))
}

/// Whether the arguments are what `takes` says. `loose`: numbers and flags may come as texts, as in a query.
pub fn check(
    who: &str,
    takes: &[Field],
    given: &Map<String, Value>,
    loose: bool,
) -> Result<(), String> {
    if let Some(name) = given.keys().find(|k| !takes.iter().any(|f| f.0 == **k)) {
        let known: Vec<_> = takes.iter().map(|f| f.0).collect();
        let known = if known.is_empty() { "nothing".into() } else { known.join(", ") };
        return Err(format!("{who} takes no \"{name}\". It takes {known}"));
    }
    for Field(name, kind, needed, _) in takes {
        let value = given.get(*name).filter(|v| !v.is_null());
        let blank = value.and_then(Value::as_str).is_some_and(|t| t.trim().is_empty());
        let Some(value) = value.filter(|_| !(blank && *needed)) else {
            if *needed {
                return Err(format!("{who} needs \"{name}\""));
            }
            continue;
        };
        let read = value.as_str().filter(|_| loose).and_then(|t| serde_json::from_str(t).ok());
        if let (Some(what), true) =
            (kind.wants(value), read.is_none_or(|r: Value| kind.wants(&r).is_some()))
        {
            return Err(format!("{who} needs {what} as \"{name}\""));
        }
    }
    Ok(())
}

pub fn find(name: &str) -> Option<&'static Tool> {
    TOOLS.iter().find(|t| t.name == name)
}

/// Out in the internet, not only between this computer and the PS3.
const WORLD: [&str; 3] = ["game_updates", "game_updates_install", "unpack_start"];

/// What `tools/list` says. `looks`: only those that change nothing, and `api_request`, which looks at each call.
pub fn list(looks: bool) -> Vec<Value> {
    let one = |t: &Tool| {
        let reads = t.does == Reads;
        json!({
            "name": t.name,
            "title": t.title,
            "description": t.about,
            "inputSchema": routes::object(t.takes),
            "annotations": {
                "title": t.title,
                "readOnlyHint": reads,
                "destructiveHint": t.does == Loses,
                "idempotentHint": reads,
                "openWorldHint": WORLD.contains(&t.name),
            },
            "_meta": { "ps3upload/screen": t.group },
        })
    };
    let shown = |t: &&Tool| !looks || t.does == Reads || t.name == "api_request";
    TOOLS.iter().filter(shown).map(one).collect()
}

/// What this call can do: for `api_request` that depends on the address.
pub fn does(tool: &Tool, args: &Args) -> Does {
    match tool.name {
        "api_request" => route_of(args).map_or(Loses, |r| r.does),
        _ => tool.does,
    }
}
