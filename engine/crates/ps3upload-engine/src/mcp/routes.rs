//! Every address of the engine's API with what it takes and answers: for `GET /api/openapi.json`, the app's
//! MCP & API screen, and the assistants' `api_...` tools. A test compares it with `api::router`.

use std::sync::OnceLock;

use serde_json::{json, Map, Value};

/// What a parameter is.
#[derive(Debug, Clone, Copy)]
pub enum Kind {
    Text,
    Flag,
    Number(u64, u64),
    /// Also below zero.
    Whole(i64, i64),
    One(&'static [&'static str]),
    /// One of these numbers.
    Of(&'static [u64]),
    Texts,
    Object,
}
use Kind::*;

impl Kind {
    pub fn schema(self) -> Value {
        match self {
            Text => json!({ "type": "string" }),
            Flag => json!({ "type": "boolean" }),
            Number(from, u64::MAX) => json!({ "type": "integer", "minimum": from }),
            Number(from, to) => json!({ "type": "integer", "minimum": from, "maximum": to }),
            Whole(from, to) => json!({ "type": "integer", "minimum": from, "maximum": to }),
            One(words) => json!({ "type": "string", "enum": words }),
            Of(numbers) => json!({ "type": "integer", "enum": numbers }),
            Texts => json!({ "type": "array", "items": { "type": "string" } }),
            Object => json!({ "type": "object" }),
        }
    }

    /// `None`: this fits. Else what would.
    pub fn wants(self, value: &Value) -> Option<String> {
        let (fits, what) = match self {
            Text => (value.is_string(), "a text".to_string()),
            Flag => (value.is_boolean(), "true or false".into()),
            Number(from, to) => (
                value.as_u64().is_some_and(|n| (from..=to).contains(&n)),
                format!("a number from {from} to {to}"),
            ),
            Whole(from, to) => (
                value.as_i64().is_some_and(|n| (from..=to).contains(&n)),
                format!("a number from {from} to {to}"),
            ),
            One(words) => (
                value.as_str().is_some_and(|w| words.contains(&w)),
                format!("one of: {}", words.join(", ")),
            ),
            Of(numbers) => {
                let all: Vec<_> = numbers.iter().map(u64::to_string).collect();
                (
                    value.as_u64().is_some_and(|n| numbers.contains(&n)),
                    format!("one of: {}", all.join(", ")),
                )
            }
            Texts => (
                value.as_array().is_some_and(|all| all.iter().all(Value::is_string)),
                "a list of texts".into(),
            ),
            Object => (value.is_object(), "an object".into()),
        };
        (!fits).then_some(what)
    }
}

/// A parameter: its name, what it is, whether it is needed, and what it means.
#[derive(Debug, Clone, Copy)]
pub struct Field(pub &'static str, pub Kind, pub bool, pub &'static str);

pub const fn need(name: &'static str, kind: Kind, about: &'static str) -> Field {
    Field(name, kind, true, about)
}

pub const fn may(name: &'static str, kind: Kind, about: &'static str) -> Field {
    Field(name, kind, false, about)
}

/// `{"type": "object", ...}` of some parameters.
pub fn object(fields: &[Field]) -> Value {
    let one = |f: &Field| {
        let mut schema = f.1.schema();
        schema["description"] = f.3.into();
        (f.0.to_string(), schema)
    };
    let needed: Vec<_> = fields.iter().filter(|f| f.2).map(|f| f.0).collect();
    json!({
        "type": "object",
        "properties": fields.iter().map(one).collect::<Map<_, _>>(),
        "required": needed,
        "additionalProperties": false,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Does {
    /// Only looks.
    Reads,
    /// Changes something, and nothing is lost by it.
    Changes,
    /// Can lose something, or break off what somebody does.
    Loses,
}
use Does::*;

pub struct Route {
    pub method: &'static str,
    /// Without `/api`.
    pub path: &'static str,
    pub about: &'static str,
    pub query: &'static [Field],
    pub body: &'static [Field],
    pub answer: &'static str,
    pub does: Does,
    /// Why no assistant gets to it.
    pub closed: Option<&'static str>,
}

const PATH: Field = need("path", Text, "A path on the PS3, like /dev_hdd0/packages");
const HERE: Field = need("path", Text, "A full path on the engine's computer");
const TRANSFER: &str = "The transfer: id, kind, status (queued, running, paused, done, failed, cancelled), message, bytes_done, bytes_total, files_done, files_total, bytes_per_second";
const STARTED: &str = "How it goes: state (running, done, failed, stopped), bytes_done, bytes_total, error. Ask with GET until it is not running";
const NONE: &str = "Nothing, or why it did not work";
const OWNER: &str = "This is for the person to decide, in PS3Upload under MCP & API";

const fn route(
    method: &'static str,
    path: &'static str,
    does: Does,
    about: &'static str,
    answer: &'static str,
) -> Route {
    Route { method, path, about, query: &[], body: &[], answer, does, closed: None }
}

impl Route {
    const fn asks(mut self, query: &'static [Field]) -> Self {
        self.query = query;
        self
    }

    const fn takes(mut self, body: &'static [Field]) -> Self {
        self.body = body;
        self
    }

    const fn closed(mut self, why: &'static str) -> Self {
        self.closed = Some(why);
        self
    }
}

/// The engine cannot know it: it may run on a server.
const ZONE: Field = may(
    "zone",
    Whole(-840, 840),
    "How many minutes the time where the person is, is ahead of UTC. As told before when left out",
);
pub const CLOCK_FIELDS: &[Field] = &[
    may("set", Flag, "Set it now. Only in the PS3's menu"),
    may(
        "keep",
        Flag,
        "Set it whenever it is more than a minute off while PS3Upload looks and no game runs",
    ),
    may(
        "itself",
        Flag,
        "The PS3 asks public time servers by itself when it lost the time, also without a computer",
    ),
    ZONE,
];
const CONSOLE_FIELDS: &[Field] = &[
    may("host", Text, "Its address, like 192.168.1.50. Needed for a new one"),
    may("name", Text, "A name for it"),
    may("password", Text, "The password of webMAN's FTP, when it has one. Empty: none"),
    may("ftp_port", Number(1, 65535), "webMAN's FTP, 21"),
    may("http_port", Number(1, 65535), "webMAN's page, 80"),
    may("helper_port", Number(0, 65535), "PS3Upload's helper on the PS3, 9140. 0: do not use it"),
    may("loader_port", Number(0, 65535), "PS3Upload's loader on the PS3, 9021. 0: do not use it"),
];

const OPTIONS: &str = "existing (replace, skip_same_size), verify, install (one .pkg), split (a disc image in parts), moves (a copy: delete the original at the end)";

#[rustfmt::skip]
pub const ROUTES: &[Route] = &[
    // The engine
    route("GET", "/version", Reads, "The engine's version, and those of the programs for the PS3 inside it.", "app, version, ps3 (loader, helper, play), private"),
    route("GET", "/openapi.json", Reads, "This list, as an OpenAPI 3.1 document.", "The document"),
    route("GET", "/log", Reads, "What happened last, without addresses, names of PS3s, passwords and keys.", "lines: the newest last")
        .asks(&[may("lines", Number(1, 1000), "How many, 200 when left out")]),
    route("POST", "/report", Changes, "Saves a bug report into the Downloads folder, without addresses, passwords and keys. Asks every PS3 on the list.", "path"),
    route("GET", "/window", Reads, "Whether PS3Upload stays open in the menu bar or the system tray when its window is closed.", "can, available, mac, close, minimize, show, quit"),
    route("POST", "/window", Changes, "Chooses that. Only a desktop app can do it.", "can, available, mac, close, minimize, show, quit")
        .takes(&[may("close", Flag, "Closing the window hides it"), may("minimize", Flag, "Making it small hides it, not on a Mac"),
            may("show", Text, "The word in the icon's menu that brings the window back"), may("quit", Text, "The word that ends PS3Upload")]),
    route("POST", "/window/show", Changes, "Brings the window back when it may be hidden.", "shown"),
    route("GET", "/update", Reads, "Whether this PS3Upload can update itself, and how far that is.", "can, running, done, total, error"),
    route("GET", "/update/newest", Reads, "The newest PS3Upload on SourceForge, for when GitHub cannot be reached.", "version"),
    route("POST", "/update", Loses, "Installs the newest PS3Upload. The app starts again after it.", "can, running, done, total, error"),
    route("POST", "/captures", Changes, "Saves a picture or a clip of Play into the Downloads folder. The body is the file itself (PNG, MP4 or WebM).", "path")
        .closed("This is for the app's Play screen: it takes a picture, not JSON"),
    // PS3s
    route("POST", "/discover", Reads, "Looks for PS3s on this computer's networks. Takes some seconds.", "A list: host, what"),
    route("GET", "/consoles", Reads, "The PS3s on the list.", "A list: id, name, host, ftp_port, http_port, has_password"),
    route("POST", "/consoles", Changes, "Puts a PS3 on the list.", "The PS3, with its id").takes(CONSOLE_FIELDS),
    route("PATCH", "/consoles/{id}", Changes, "Changes a PS3 on the list. What is left out stays.", "The PS3").takes(CONSOLE_FIELDS),
    route("DELETE", "/consoles/{id}", Loses, "Takes a PS3 off the list. Nothing changes on the PS3.", NONE),
    route("GET", "/consoles/{id}/status", Reads, "Whether the PS3 answers, its temperatures, drives, and what runs.", "helper, webman, sensors (cpu_c, rsx_c, fan_percent, fan_taken), volumes (path, free), can_install, starts_with_ps3, running (state, id, title), disc, fan (choice, holder, keep, trouble), clock (state, minutes, shown, world, zone, itself, mended, keep, ended)")
        .asks(&[ZONE]),
    // Files on the PS3
    route("GET", "/consoles/{id}/files", Reads, "What is in a folder on the PS3.", "path, entries (name, dir, size, modified, can_change), can_add")
        .asks(&[may("path", Text, "The folder, like /dev_hdd0/packages. The drives when left out")]),
    route("GET", "/consoles/{id}/size", Reads, "How much is in a folder on the PS3. A large game takes some seconds.", "bytes, files, folders, whole").asks(&[PATH]),
    route("GET", "/consoles/{id}/speed", Reads, "How fast this PS3 took large files so far.", "bytes_per_second, or null before the first one"),
    route("POST", "/consoles/{id}/speed", Changes, "Measures it now: sends 24 MB to the PS3 and gets them back. Not while a transfer or a game runs.", "answer_ms, up, down: bytes per second"),
    route("GET", "/consoles/{id}/find", Reads, "Files and folders whose name has all the words. At most 300, and 45 seconds.", "found (path, dir, size), whole: everything was looked at")
        .asks(&[need("words", Text, "What the name has in it"), may("path", Text, "Where to begin. The internal drive when left out")]),
    route("POST", "/consoles/{id}/mkdir", Changes, "Makes a folder on the PS3.", "path").takes(&[PATH]),
    route("POST", "/consoles/{id}/rename", Changes, "Renames or moves something within one drive of the PS3, never over something that is there.", "path")
        .takes(&[need("from", Text, "What, on the PS3"), need("to", Text, "Its new path")]),
    route("POST", "/consoles/{id}/delete", Loses, "Deletes a file, or a folder with everything in it, from the PS3 for good.", NONE).takes(&[PATH]),
    // Games
    route("GET", "/consoles/{id}/games", Reads, "The games, apps and their data on the internal drive.", "A list: path, id, title, version, kind (game, app, data, other), modified"),
    route("GET", "/consoles/{id}/game", Reads, "One game: its version and what it needs.", "path, id, title, version, needs, category, content_id, starts, background")
        .asks(&[need("path", Text, "The game's folder, like /dev_hdd0/game/BLES01234")]),
    route("GET", "/consoles/{id}/game/check", Reads, "Why a game does not start, as far as that can be seen from outside.", "A list: what, level (ok, hint, bad), detail").asks(&[need("path", Text, "The game's folder or disc image")]),
    route("GET", "/consoles/{id}/picture", Reads, "The picture of a game, save, disc image or photo.", "The picture itself, or 404 when it has none")
        .asks(&[PATH, may("large", Flag, "The one behind the PS3's menu"), may("size", Number(0, u64::MAX), "A disc image's size, from the list"), may("at", Text, "A disc image's time, from the list")]),
    route("POST", "/consoles/{id}/start", Changes, "Starts a game or a disc image. Nothing may be open on the PS3.", NONE)
        .takes(&[may("path", Text, "The game's folder or the image. What is in the drive when left out")]),
    route("POST", "/consoles/{id}/close", Loses, "Closes the game that runs. What was not saved in it is lost.", NONE)
        .takes(&[may("id", Text, "Only when this game runs, like BLES01234")]),
    route("GET", "/consoles/{id}/updates", Reads, "The updates of a game that are newer than what the PS3 has. Asks Sony's server.", "has, updates (version, size, needs)")
        .asks(&[need("title", Text, "The game's ID, like BLES01234")]),
    route("POST", "/consoles/{id}/updates", Loses, "Gets a game's newer updates and installs them, oldest first.", STARTED)
        .takes(&[need("title", Text, "The game's ID, like BLES01234"), need("name", Text, "The game's name, for messages")]),
    route("GET", "/updates", Reads, "How getting a game's updates goes.", "null when there is nothing; else state, id, title, bytes_done, bytes_total, files_done, files_total, error"),
    route("DELETE", "/updates", Changes, "Stops getting updates, or forgets what ended.", NONE),
    // Discs, photos
    route("GET", "/consoles/{id}/discs", Reads, "The disc images on the PS3's drives.", "A list: path, name, system, size, modified, files"),
    route("GET", "/consoles/{id}/disc", Reads, "What a disc image on the PS3 is.", "system, id, title, version, encrypted")
        .asks(&[PATH, may("size", Number(0, u64::MAX), "Its size, from the list"), may("at", Text, "Its time, from the list")]),
    route("POST", "/consoles/{id}/disc", Changes, "Puts a disc image into the PS3's drive, or takes it out.", NONE)
        .takes(&[may("path", Text, "The image. Left out: take out the one that is in")]),
    route("GET", "/consoles/{id}/media", Reads, "The photos and videos on the PS3.", "A list: path, name, video, size, modified"),
    // Saves
    route("GET", "/consoles/{id}/saves", Reads, "The saves on the PS3.", "users, saves (path, user, name, title, detail, modified)"),
    route("POST", "/consoles/{id}/saves/restore", Loses, "Puts a backup of a save back. The save that is there is moved aside, not deleted.", "transfer: the one that does it")
        .takes(&[need("source", Text, "The backup's folder on the engine's computer"), need("user", Text, "The user's number on the PS3, like 00000001")]),
    route("GET", "/consoles/{id}/saves/auto", Reads, "Whether saves are backed up by themselves.", "null when that is off; else folder, looked, problem"),
    route("GET", "/consoles/{id}/saves/kept", Reads, "The backups of saves that were made by themselves, newest first. The path of one goes to saves/restore.", "A list: name, user, title, detail, states (path, at)"),
    route("POST", "/consoles/{id}/saves/auto", Changes, "Turns backing up saves by itself on or off.", "plan, started: how many saves it copies now")
        .takes(&[may("folder", Text, "Where the backups go, on the engine's computer. Left out: off")]),
    // Tidying up
    route("GET", "/consoles/{id}/leftovers", Reads, "What takes room on the PS3 and is not needed any more.", "A list: path, name, kind (package, waiting, part, save, settings), size, modified"),
    route("POST", "/consoles/{id}/leftovers", Loses, "Deletes some of what the list of leftovers has.", "removed: how many")
        .takes(&[need("paths", Texts, "Paths from that list")]),
    // The PS3 itself
    route("POST", "/consoles/{id}/notify", Changes, "Shows a message on the TV.", NONE).takes(&[need("message", Text, "At most 150 characters")]),
    route("POST", "/consoles/{id}/power", Loses, "Restarts the PS3 or turns it off. What is open is closed without saving.", NONE)
        .takes(&[need("action", One(&["restart", "shutdown"]), "What to do")]),
    route("POST", "/consoles/{id}/fan", Changes, "Who looks after the fan: the PS3, a smart mode, or a number of degrees it is kept below. The PS3 remembers it. Takes up to 10 seconds.", "fan (choice, holder, keep, trouble), saved")
        .takes(&[may("choice", One(&crate::care::FAN_CHOICES), "auto: the PS3 decides. quiet, balanced, cool: smart, about 70, 65 and 60 degrees. Or degrees. auto when left out"), may("target", Of(&[60, 65, 70, 75]), "Degrees, in place of choice")]),
    route("GET", "/consoles/{id}/clock", Reads, "What the PS3's clock, its clock chip and its time zone say, word for word.", "clock, network, now")
        .asks(&[may("network", Flag, "Also what two public time servers say, asked by the PS3")]),
    route("POST", "/consoles/{id}/clock", Changes, "Sets the PS3's clock, so that it shows the time of a time zone, or says who looks after it.", NONE)
        .takes(CLOCK_FIELDS),
    route("POST", "/consoles/{id}/boot", Changes, "Whether PS3Upload starts with the PS3.", "on").takes(&[need("on", Flag, "Yes or no")]),
    route("POST", "/consoles/{id}/install", Loses, "Installs a package that is on the PS3. Only through webMAN MOD, without PS3Upload on the PS3.", NONE)
        .takes(&[need("path", Text, "The .pkg on the PS3")]),
    route("GET", "/consoles/{id}/run", Reads, "The plugin that was started last on this PS3, and those used before that are still on this computer. A restart of the PS3 ends a plugin, which this does not know.", "last, used"),
    route("POST", "/consoles/{id}/run", Loses, "Runs a plugin (.sprx) on the PS3 in place of the one before, or stops it. A bad one can freeze the PS3.", "answer")
        .takes(&[may("path", Text, "The .sprx on the engine's computer. Left out: stop the one that runs")]),
    // Remote Play
    route("GET", "/consoles/{id}/play", Loses, "The controller, the menu's picture and Remote Play. A WebSocket.", "Pictures and messages, as long as it is open")
        .asks(&[may("picture", Flag, "Remote Play's picture"), may("menu", Flag, "The menu's picture")])
        .closed("This is a WebSocket for the app's Play screen"),
    route("GET", "/consoles/{id}/remote-play/pairing", Reads, "How many devices are paired for Remote Play.", "slots, paired, free, missing")
        .closed("Pairing belongs to the person at the PS3, on the app's Play screen"),
    route("POST", "/consoles/{id}/remote-play/pair", Loses, "Pairs this computer for Remote Play: changes the PS3's settings and restarts it.", "paired, restarted, pairing")
        .takes(&[need("confirm", Flag, "Somebody is at the PS3 and agrees")])
        .closed("Pairing belongs to the person at the PS3, on the app's Play screen"),
    // This computer
    route("GET", "/local", Reads, "What is in a folder on the engine's computer.", "path, parent, entries (name, path, dir, size, changed)")
        .asks(&[may("path", Text, "The folder. The home folder when left out")]),
    route("POST", "/local/size", Reads, "How much some files and folders of the engine's computer come to.", "bytes, files; null when it took too long")
        .takes(&[need("paths", Texts, "Full paths")]),
    route("POST", "/local/mkdir", Changes, "Makes a folder on the engine's computer.", "name, path, dir, size, changed")
        .takes(&[need("path", Text, "The folder it goes into"), need("name", Text, "Its name")]),
    route("GET", "/places", Reads, "Where files usually are on the engine's computer: home, downloads, drives.", "A list: kind, name, path"),
    route("POST", "/inbox", Changes, "Hands a file over from another device. The body is the file itself.", "name, path, dir, size")
        .asks(&[need("name", Text, "The file's name")])
        .closed("This takes a whole file, not JSON. Name a file of the engine's computer instead"),
    // Archives and links
    route("POST", "/unpack", Changes, "Unpacks a .zip or .7z on the engine's computer, or gets a file from a link first. One of the two.", STARTED)
        .takes(&[may("path", Text, "The archive, a full path"), may("link", Text, "The address of a file")]),
    route("GET", "/unpack", Reads, "How unpacking goes.", "null when there is nothing; else state, name, bytes_done, bytes_total, folder (what came out), error"),
    route("DELETE", "/unpack", Changes, "Stops unpacking, or lets go of what came out. Files that a transfer needs stay.", NONE),
    // Disc images and game folders here
    route("POST", "/disc-images/inspect", Reads, "What a disc image on the engine's computer is.", "info (system, id, title, version, encrypted), size, folder: where it belongs on a drive of the PS3").takes(&[HERE]),
    route("POST", "/game-folders/inspect", Reads, "What the folder of a disc game on the engine's computer is.", "title, title_id, version, bytes, files, eboot_home_ready, extras (rel, title, kind, readable, has_eboot), omitted, warnings").takes(&[HERE]),
    route("POST", "/game-folders/import", Loses, "Copies such a folder into the PS3's Game menu, then installs the extras that were chosen.", "A list of the transfers that do it")
        .takes(&[need("console", Text, "The PS3's id"), HERE, may("extras", Texts, "The `rel` of extras to install too"), may("replace", Flag, "Also when the PS3 has this game already"), may("options", Object, OPTIONS)]),
    route("POST", "/game-folders/package", Changes, "Makes a disc image or a .pkg of such a folder, on the engine's computer.", STARTED)
        .takes(&[HERE, may("image", Flag, "A disc image (.iso)"), may("out_dir", Text, "The folder for it. Beside the game when left out")]),
    route("GET", "/game-folders/package", Reads, "How making it goes.", "null when there is nothing; else state, image, title, bytes_done, bytes_total, package (path, bytes), error"),
    route("DELETE", "/game-folders/package", Changes, "Stops making it, or forgets the one that is done.", NONE),
    // Transfers
    route("GET", "/transfers", Reads, "All transfers.", TRANSFER),
    route("POST", "/transfers", Loses, "Starts a transfer. Files with the same names on the PS3 are replaced unless `options` says otherwise.", TRANSFER)
        .takes(&[need("kind", One(&["upload", "download", "copy"]), "upload: to the PS3. download: from it. copy: on the PS3 itself"), need("console", Text, "The PS3's id"), need("source", Text, "The full path of the file or folder"), need("into", Text, "The folder it goes into"), may("options", Object, OPTIONS)]),
    route("POST", "/consoles/{id}/phone", Changes, "Lets phones in this network be controllers for what plays here: the address for them, and as a QR code.", "url, path, size").closed(OWNER),
    route("DELETE", "/consoles/{id}/phone", Changes, "Ends that.", NONE).closed(OWNER),
    route("GET", "/phones", Changes, "What those phones press. A WebSocket.", "Phones and states, as long as it is open").closed("This is a WebSocket for the app's Play screen"),
    route("GET", "/alerts", Reads, "Which services PS3Upload writes to when something is done or goes wrong, and about what.", "channels (id, service, at), events (done, failed, hot)").closed(OWNER),
    route("POST", "/alerts", Changes, "Chooses about what.", "channels, events")
        .takes(&[may("done", Flag, "All transfers are over"), may("failed", Flag, "One stopped"), may("hot", Flag, "A PS3 is too warm")]).closed(OWNER),
    route("POST", "/alerts/channels", Changes, "Adds a service.", "channels, events")
        .takes(&[need("service", One(&["ntfy", "discord", "telegram", "webhook"]), "Which"), need("secret", Text, "Its address, or a Telegram bot's token"), may("chat", Text, "Telegram's chat")]).closed(OWNER),
    route("POST", "/alerts/channels/{id}", Changes, "Sends a message to try it.", NONE).closed(OWNER),
    route("DELETE", "/alerts/channels/{id}", Changes, "Takes a service off the list.", "channels, events").closed(OWNER),
    route("GET", "/consoles/{id}/text", Reads, "The first 256 KB of a text file on the PS3.", "text, whole").asks(&[need("path", Text, "The file")]),
    route("GET", "/consoles/{id}/trophies", Reads, "A game's trophies, and which of them were earned, for each user.", "A list: user, title, trophies (id, grade, hidden, name, detail, earned, at, picture)").asks(&[need("title", Text, "The game's name")]),
    route("GET", "/consoles/{id}/tasks", Reads, "What PS3Upload does at a time of day.", "A list: id, console, what, at, days, done").asks(&[may("zone", Whole(-1440, 1440), "Minutes the person's time is ahead of UTC")]),
    route("POST", "/consoles/{id}/tasks", Loses, "Adds one: `send` goes on with paused transfers, `backup` backs up saves, `off` turns the PS3 off when nothing runs. Every day.", "The list")
        .takes(&[need("what", One(&["send", "backup", "off"]), "What"), need("at", Number(0, 1439), "Minutes since midnight"), need("zone", Whole(-1440, 1440), "Minutes the person's time is ahead of UTC")]),
    route("DELETE", "/consoles/{id}/tasks/{task}", Changes, "Takes one off the list.", "The list"),
    route("GET", "/pace", Reads, "How fast transfers may be, and whether this computer stays awake for them.", "limit: bytes per second, null when there is none; awake"),
    route("POST", "/pace", Changes, "Chooses that. Without `limit` there is none.", "limit, awake")
        .takes(&[may("limit", Number(0, 1_000_000_000), "Bytes per second. 0 or nothing: as fast as it goes"), may("awake", Flag, "The computer does not sleep while something is sent")]),
    route("GET", "/consoles/{id}/off-when-done", Reads, "Whether the PS3 is turned off when everything was sent.", "on"),
    route("POST", "/consoles/{id}/off-when-done", Loses, "Turns the PS3 off once everything that waits was sent, this one time. Not under a game.", "on").takes(&[need("on", Flag, "Yes or no")]),
    route("GET", "/consoles/{id}/played", Reads, "What was played on this PS3 while PS3Upload was there to see it, the last played first.", "A list: id, title, last, seconds, times"),
    route("DELETE", "/consoles/{id}/played", Changes, "Forgets that list.", NONE),
    route("DELETE", "/transfers/{id}", Changes, "Takes a transfer that is over off the list. No file is deleted.", NONE),
    route("POST", "/transfers/{id}/{action}", Changes, "Pauses, goes on with, or cancels a transfer, or takes it before the others: `action` is pause, resume, cancel or first.", TRANSFER),
    // Assistants
    route("GET", "/mcp/access", Reads, "Whether assistants may change something.", "read_only: what counts; setting: the app's switch; locked: the engine's environment decides").closed(OWNER),
    route("PUT", "/mcp/access", Changes, "Lets assistants change something, or only look.", "read_only, setting, locked")
        .takes(&[need("read_only", Flag, "true: they only look")]).closed(OWNER),
    route("GET", "/mcp/calls", Reads, "What assistants did last, since the engine started.", "client (name, version, at), calls (at, tool, title, target, does, result, why)").closed(OWNER),
    route("GET", "/mcp/agents", Reads, "Which assistants of this computer have PS3Upload. Only for the page on the engine's own computer.", "can, url, program, agents (agent, found, added, url, can_remove, unclear)").closed(OWNER),
    route("POST", "/mcp/agents/{agent}", Changes, "Adds PS3Upload to an assistant with the assistant's own command: claude-code, codex or opencode.", "The assistant, as in the list").closed(OWNER),
    route("DELETE", "/mcp/agents/{agent}", Changes, "Takes PS3Upload out of an assistant again.", "The assistant, as in the list").closed(OWNER),
];

/// Whether `path` is one of `of`, whose `{names}` stand for one part each.
fn fits(of: &str, path: &str) -> bool {
    let (mut of, mut path) = (of.split('/'), path.split('/'));
    loop {
        match (of.next(), path.next()) {
            (None, None) => return true,
            (Some(o), Some(p)) if o == p || (o.starts_with('{') && !p.is_empty()) => {}
            _ => return false,
        }
    }
}

/// The route that answers this; a path without `/api`, as it is or with its `{names}`.
pub fn find(method: &str, path: &str) -> Option<&'static Route> {
    let exact = |r: &&Route| r.method == method && r.path == path;
    let open = |r: &&Route| r.method == method && fits(r.path, path);
    ROUTES.iter().find(exact).or_else(|| ROUTES.iter().find(open))
}

/// Those whose address or description has every word.
pub fn search(words: &str, method: Option<&str>) -> Vec<&'static Route> {
    let words: Vec<_> = words.split_whitespace().map(str::to_lowercase).collect();
    let has = |r: &&Route| {
        let all = format!("{} {}", r.path, r.about).to_lowercase();
        method.is_none_or(|m| r.method == m) && words.iter().all(|w| all.contains(w.as_str()))
    };
    ROUTES.iter().filter(has).collect()
}

fn part_about(route: &Route, name: &str) -> &'static str {
    match name {
        "action" => "pause, resume or cancel",
        "agent" => "claude-code, codex or opencode",
        _ if route.path.starts_with("/transfers") => "The transfer's id",
        _ => "The PS3's id, from GET /api/consoles",
    }
}

/// One route as OpenAPI has it.
pub fn describe(route: &Route) -> Value {
    let parts = route.path.split('/').filter_map(|p| p.strip_prefix('{')?.strip_suffix('}'));
    let parts = parts.map(|name| {
        json!({ "name": name, "in": "path", "required": true, "description": part_about(route, name), "schema": { "type": "string" } })
    });
    let query = route.query.iter().map(|f| {
        json!({ "name": f.0, "in": "query", "required": f.2, "description": f.3, "schema": f.1.schema() })
    });
    let mut own = json!({ "does": route.does });
    if let Some(why) = route.closed {
        own["closed_to_assistants"] = why.into();
    }
    let mut all = json!({
        "summary": route.about,
        "parameters": parts.chain(query).collect::<Vec<_>>(),
        "responses": {
            "200": { "description": route.answer },
            "default": { "description": "It did not work: {\"error\": why}" },
        },
        "x-ps3upload": own,
    });
    if !route.body.is_empty() {
        let schema = object(route.body);
        all["requestBody"] =
            json!({ "required": true, "content": { "application/json": { "schema": schema } } });
    }
    all
}

pub fn openapi() -> &'static Value {
    static DOCUMENT: OnceLock<Value> = OnceLock::new();
    DOCUMENT.get_or_init(|| {
        let mut paths = Map::new();
        for route in ROUTES {
            let at = paths.entry(format!("/api{}", route.path)).or_insert_with(|| json!({}));
            at[route.method.to_lowercase()] = describe(route);
        }
        json!({
            "openapi": "3.1.0",
            "info": {
                "title": "PS3Upload",
                "version": env!("CARGO_PKG_VERSION"),
                "description": "The engine's API, on this computer only unless its owner lets others in (PS3UPLOAD_ALLOW_IP). It has no password. Addresses can change between versions.",
            },
            "servers": [{ "url": "/" }],
            "paths": paths,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    /// `METHOD /path` of every `.route(...)` in a piece of source.
    fn in_source(source: &str, all: &mut BTreeSet<String>) {
        for piece in source.split(".route(").skip(1) {
            let path = piece.split('"').nth(1).unwrap();
            let mut depth = 1;
            let end = piece.find(|c| {
                depth += i32::from(c == '(') - i32::from(c == ')');
                depth == 0
            });
            let handlers = &piece[..end.unwrap()];
            for method in ["get", "post", "put", "patch", "delete"] {
                let call = format!("{method}(");
                let own = |(at, _): (usize, &str)| {
                    !handlers[..at].ends_with(|c: char| c.is_alphanumeric() || c == '_')
                };
                if handlers.match_indices(&call).any(own) {
                    all.insert(format!("{} {path}", method.to_uppercase()));
                }
            }
        }
    }

    #[test]
    fn has_every_address_of_the_api_and_no_other() {
        let mut there = BTreeSet::new();
        in_source(include_str!("../api.rs"), &mut there);
        let owner = include_str!("mod.rs").split("pub fn owner").nth(1).unwrap();
        in_source(owner.split("\n}\n").next().unwrap(), &mut there);
        there.remove("POST /mcp");
        there.remove("DELETE /mcp");
        let here: BTreeSet<_> = ROUTES.iter().map(|r| format!("{} {}", r.method, r.path)).collect();
        assert_eq!(here.len(), ROUTES.len());
        assert_eq!(here, there);
    }

    #[test]
    fn finds_a_route() {
        let path = |method, path| find(method, path).map(|r| r.path);
        assert_eq!(path("GET", "/consoles/5/status"), Some("/consoles/{id}/status"));
        assert_eq!(path("GET", "/consoles/{id}/status"), Some("/consoles/{id}/status"));
        assert_eq!(path("POST", "/transfers/5/pause"), Some("/transfers/{id}/{action}"));
        assert_eq!(path("PUT", "/mcp/access"), Some("/mcp/access"));
        for (method, wrong) in [
            ("POST", "/version"),
            ("GET", "/consoles//status"),
            ("GET", "/consoles/5/status/"),
            ("GET", "/mc%70/access"),
            ("GET", ""),
        ] {
            assert_eq!(path(method, wrong), None, "{method} {wrong}");
        }
        assert!(search("SAVES backed up", None).iter().any(|r| r.path.ends_with("/saves/auto")));
        assert!(search("transfers", Some("DELETE")).iter().all(|r| r.method == "DELETE"));
        assert!(search("no such thing", None).is_empty());
    }

    #[test]
    fn a_document_that_can_be_used() {
        let all = openapi();
        let import = &all["paths"]["/api/game-folders/import"]["post"];
        let schema = &import["requestBody"]["content"]["application/json"]["schema"];
        assert_eq!(schema["required"], json!(["console", "path"]));
        let act = &all["paths"]["/api/transfers/{id}/{action}"]["post"]["parameters"];
        assert_eq!(act.as_array().unwrap().len(), 2);
        assert!(all["paths"]["/api/mcp/access"]["put"]["x-ps3upload"]["closed_to_assistants"]
            .is_string());
    }

    #[test]
    fn says_what_fits() {
        assert_eq!(Number(0, 5).wants(&json!(5)), None);
        assert!(Number(0, 5).wants(&json!(6)).unwrap().contains("0 to 5"));
        assert!(One(&["a", "b"]).wants(&json!("c")).unwrap().contains("a, b"));
        assert!(Of(&[60]).wants(&json!(61)).is_some() && Of(&[60]).wants(&json!(60)).is_none());
        assert!(Texts.wants(&json!(["a", 1])).is_some() && Texts.wants(&json!([])).is_none());
    }
}
