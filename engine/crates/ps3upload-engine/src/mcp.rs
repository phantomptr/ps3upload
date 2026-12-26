//! For AI assistants on this computer: the Model Context Protocol at `/mcp` (one JSON answer per POST, no
//! sessions). Every tool is one call of the engine's own API, so its rules hold here too: only this
//! computer, and never what the PS3 needs to start.

use axum::body::{to_bytes, Body, Bytes};
use axum::http::{header, Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router};
use serde_json::{json, Value};
use tower::ServiceExt;

const VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LARGEST_ANSWER: usize = 8 << 20;

const INSTRUCTIONS: &str =
    "PS3Upload's engine: it works with the user's jailbroken PS3s (files, package installs, games, disc images, messages, power).\n\
- Pass `console`, an id from consoles_list, to every tool that touches a PS3. consoles_find looks for PS3s on the network; console_add puts one on the list.\n\
- PS3Upload must be open on the PS3 (Game column). When it does not answer, ask the user to open it there; do not try other ports.\n\
- Tools marked destructive (deleting, replacing files, closing a game, restarting or turning off, running a plugin) need the user's yes first: say what will happen and on which PS3, and wait.\n\
- send and fetch only start a transfer; transfers_list shows how it goes. If one stops, look at its message before you start another.\n\
- A `path_here` is on this computer; every other path is on the PS3 and starts with /dev_hdd0 or /dev_usb000.";

/// A tool: name, what it does, its parameters (name, type, needed, about), whether it only reads and
/// whether it can destroy something.
struct Tool {
    name: &'static str,
    about: &'static str,
    takes: &'static [(&'static str, &'static str, bool, &'static str)],
    reads: bool,
    destroys: bool,
}

const CONSOLE: (&str, &str, bool, &str) =
    ("console", "string", true, "The PS3's id, from consoles_list");

const TOOLS: [Tool; 25] = [
    Tool { name: "consoles_list", about: "The PS3s on the list, with their ids and addresses.", takes: &[], reads: true, destroys: false },
    Tool { name: "consoles_find", about: "Looks for PS3s on this computer's networks. Takes some seconds.", takes: &[], reads: true, destroys: false },
    Tool { name: "console_add", about: "Puts a PS3 on the list.", takes: &[("host", "string", true, "Its address, like 192.168.1.50"), ("name", "string", false, "A name for it")], reads: false, destroys: false },
    Tool { name: "console_status", about: "Whether the PS3 answers, its temperatures, drives and free space.", takes: &[CONSOLE], reads: true, destroys: false },
    Tool { name: "files_list", about: "What is in a folder on the PS3.", takes: &[CONSOLE, ("path", "string", true, "The folder, like /dev_hdd0/packages")], reads: true, destroys: false },
    Tool { name: "files_make_folder", about: "Makes a folder on the PS3.", takes: &[CONSOLE, ("path", "string", true, "The new folder")], reads: false, destroys: false },
    Tool { name: "files_rename", about: "Renames or moves something within one drive of the PS3. Never over something that is there.", takes: &[CONSOLE, ("from", "string", true, "What"), ("to", "string", true, "Its new path")], reads: false, destroys: false },
    Tool { name: "files_delete", about: "Deletes a file, or a folder with everything in it, from the PS3 for good.", takes: &[CONSOLE, ("path", "string", true, "What to delete")], reads: false, destroys: true },
    Tool { name: "files_here", about: "What is in a folder on this computer.", takes: &[("path_here", "string", false, "The folder; without it, the home folder")], reads: true, destroys: false },
    Tool { name: "send", about: "Sends a file or folder of this computer into a folder on the PS3. Files with the same names there are replaced. A package (.pkg) can be installed.", takes: &[CONSOLE, ("path_here", "string", true, "The full path of the file or folder"), ("into", "string", true, "The folder on the PS3, like /dev_hdd0/packages"), ("install", "boolean", false, "Install it: only for one .pkg file"), ("verify", "boolean", false, "Read everything back and compare"), ("skip_same_size", "boolean", false, "Leave files that are there with the same size")], reads: false, destroys: true },
    Tool { name: "fetch", about: "Copies a file or folder of the PS3 into a folder on this computer.", takes: &[CONSOLE, ("path", "string", true, "What, on the PS3"), ("into_here", "string", true, "The full path of a folder on this computer")], reads: false, destroys: false },
    Tool { name: "copy_on_ps3", about: "Copies or moves a file or folder on the PS3 itself, for example to a USB drive. Files with the same names there are replaced. Within one drive files_rename moves at once.", takes: &[CONSOLE, ("path", "string", true, "What, on the PS3"), ("into", "string", true, "The folder on the PS3 it goes into, like /dev_usb000/games"), ("move", "boolean", false, "Delete the original once all of it was copied and compared")], reads: false, destroys: true },
    Tool { name: "folder_size", about: "How many bytes, files and folders are in a folder on the PS3. A large game takes some seconds.", takes: &[CONSOLE, ("path", "string", true, "The folder, like /dev_hdd0/game/BLES01234")], reads: true, destroys: false },
    Tool { name: "games_list", about: "The games, apps and their data on the PS3's internal drive, with titles, IDs and versions.", takes: &[CONSOLE], reads: true, destroys: false },
    Tool { name: "discs_list", about: "The disc images on the PS3's drives.", takes: &[CONSOLE], reads: true, destroys: false },
    Tool { name: "saves_list", about: "The saves on the PS3, by user.", takes: &[CONSOLE], reads: true, destroys: false },
    Tool { name: "game_start", about: "Starts a game on the PS3. Nothing may be open on it: look at `running` in console_status first.", takes: &[CONSOLE, ("path", "string", false, "The game's folder or disc image, from games_list or discs_list; without it, what is in the drive")], reads: false, destroys: false },
    Tool { name: "game_close", about: "Closes the game that runs on the PS3. What was not saved in it is lost.", takes: &[CONSOLE], reads: false, destroys: true },
    Tool { name: "disc_load", about: "Puts a disc image into the PS3's drive, or takes it out.", takes: &[CONSOLE, ("path", "string", false, "The image, from discs_list; without it, the one in the drive is taken out")], reads: false, destroys: false },
    Tool { name: "transfers_list", about: "All transfers: how far they are, and why one stopped.", takes: &[], reads: true, destroys: false },
    Tool { name: "transfer_control", about: "Pauses, goes on with, or cancels a transfer.", takes: &[("transfer", "string", true, "Its id"), ("action", "string", true, "pause, resume or cancel")], reads: false, destroys: false },
    Tool { name: "message", about: "Shows a message on the TV.", takes: &[CONSOLE, ("text", "string", true, "At most 150 characters")], reads: false, destroys: false },
    Tool { name: "power", about: "Restarts the PS3 or turns it off. What is open on it is closed without saving.", takes: &[CONSOLE, ("action", "string", true, "restart or shutdown")], reads: false, destroys: true },
    Tool { name: "plugin_run", about: "Runs a plugin (.sprx) of this computer on the PS3, in place of the one that was run before. A bad one can freeze the PS3 until it is restarted.", takes: &[CONSOLE, ("path_here", "string", true, "The full path of the .sprx file")], reads: false, destroys: true },
    Tool { name: "plugin_stop", about: "Stops the plugin that plugin_run started.", takes: &[CONSOLE], reads: false, destroys: false },
];

fn schema(t: &Tool) -> Value {
    let properties: serde_json::Map<_, _> = t
        .takes
        .iter()
        .map(|(name, kind, _, about)| {
            ((*name).into(), json!({ "type": kind, "description": about }))
        })
        .collect();
    let needed: Vec<_> = t.takes.iter().filter(|p| p.2).map(|p| p.0).collect();
    json!({
        "name": t.name,
        "description": t.about,
        "inputSchema": { "type": "object", "properties": properties, "required": needed, "additionalProperties": false },
        "annotations": { "readOnlyHint": t.reads, "destructiveHint": t.destroys, "openWorldHint": false },
    })
}

/// One path segment, so that an id cannot lead anywhere else.
fn segment(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'_' => (b as char).to_string(),
            b => format!("%{b:02X}"),
        })
        .collect()
}

/// The API call behind a tool.
fn call(tool: &Tool, args: &Value) -> Result<(Method, String, Option<Value>), String> {
    let given = args.as_object().cloned().unwrap_or_default();
    if let Some(name) = given.keys().find(|k| !tool.takes.iter().any(|p| p.0 == *k)) {
        return Err(format!("{} takes no \"{name}\"", tool.name));
    }
    for (name, kind, needed, _) in tool.takes {
        let ok = match given.get(*name) {
            None | Some(Value::Null) => !needed,
            Some(v) => {
                (*kind == "string" && v.is_string()) || (*kind == "boolean" && v.is_boolean())
            }
        };
        if !ok {
            return Err(format!("{} needs \"{name}\" ({kind})", tool.name));
        }
    }
    let text = |name: &str| given.get(name).and_then(Value::as_str).unwrap_or_default();
    let yes = |name: &str| given.get(name).and_then(Value::as_bool).unwrap_or(false);
    let at = |what: &str| format!("/consoles/{}{what}", segment(text("console")));
    let post = |path: String, body: Value| (Method::POST, path, Some(body));
    let get = |path: String| (Method::GET, path, None);
    Ok(match tool.name {
        "consoles_list" => get("/consoles".into()),
        "consoles_find" => post("/discover".into(), json!({})),
        "console_add" => {
            post("/consoles".into(), json!({ "host": text("host"), "name": text("name") }))
        }
        "console_status" => get(at("/status")),
        "files_list" => get(at(&format!("/files?path={}", segment(text("path"))))),
        "files_make_folder" => post(at("/mkdir"), json!({ "path": text("path") })),
        "files_rename" => post(at("/rename"), json!({ "from": text("from"), "to": text("to") })),
        "files_delete" => post(at("/delete"), json!({ "path": text("path") })),
        "files_here" => get(format!("/local?path={}", segment(text("path_here")))),
        "send" => {
            let existing = if yes("skip_same_size") { "skip_same_size" } else { "replace" };
            let options =
                json!({ "existing": existing, "verify": yes("verify"), "install": yes("install") });
            post(
                "/transfers".into(),
                json!({ "kind": "upload", "console": text("console"), "source": text("path_here"), "into": text("into"), "options": options }),
            )
        }
        "fetch" => post(
            "/transfers".into(),
            json!({ "kind": "download", "console": text("console"), "source": text("path"), "into": text("into_here") }),
        ),
        "copy_on_ps3" => post(
            "/transfers".into(),
            json!({ "kind": "copy", "console": text("console"), "source": text("path"), "into": text("into"), "options": { "moves": yes("move") } }),
        ),
        "folder_size" => get(at(&format!("/size?path={}", segment(text("path"))))),
        "games_list" => get(at("/games")),
        "discs_list" => get(at("/discs")),
        "saves_list" => get(at("/saves")),
        "game_start" => post(at("/start"), json!({ "path": given.get("path") })),
        "game_close" => post(at("/close"), json!({})),
        "disc_load" => post(at("/disc"), json!({ "path": given.get("path") })),
        "transfers_list" => get("/transfers".into()),
        "transfer_control" => match text("action") {
            action @ ("pause" | "resume" | "cancel") => {
                post(format!("/transfers/{}/{action}", segment(text("transfer"))), json!({}))
            }
            _ => return Err("action is pause, resume or cancel".into()),
        },
        "message" => post(at("/notify"), json!({ "message": text("text") })),
        "power" => post(at("/power"), json!({ "action": text("action") })),
        "plugin_run" => post(at("/run"), json!({ "path": text("path_here") })),
        "plugin_stop" => post(at("/run"), json!({ "path": null })),
        _ => return Err("No such tool".into()),
    })
}

async fn use_tool(api: Router, params: &Value) -> Result<Value, String> {
    let name = params["name"].as_str().unwrap_or_default();
    let tool = TOOLS.iter().find(|t| t.name == name).ok_or("No such tool")?;
    let (text, failed) = match call(tool, &params["arguments"]) {
        Err(why) => (why, true),
        Ok((method, path, body)) => {
            let body = body.map_or(Body::empty(), |b| Body::from(b.to_string()));
            let request = Request::builder()
                .method(method)
                .uri(path)
                .header(header::CONTENT_TYPE, "application/json")
                .body(body)
                .map_err(|e| e.to_string())?;
            let answer = api.oneshot(request).await.unwrap_or_else(|e| match e {});
            let failed = !answer.status().is_success();
            let bytes = to_bytes(answer.into_body(), LARGEST_ANSWER).await;
            (String::from_utf8_lossy(&bytes.map_err(|e| e.to_string())?).into_owned(), failed)
        }
    };
    Ok(json!({ "content": [{ "type": "text", "text": text }], "isError": failed }))
}

/// `api` is the engine's API without its `/api`.
pub async fn serve(api: Router, body: Bytes) -> Response {
    let error = |id: Value, code: i32, why: &str| {
        Json(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": why } }))
            .into_response()
    };
    let Ok(message) = serde_json::from_slice::<Value>(&body) else {
        return error(Value::Null, -32700, "This is not JSON");
    };
    let Some(method) = message["method"].as_str() else {
        return error(Value::Null, -32600, "One request at a time, with a method");
    };
    // A notification: nothing to say.
    let Some(id) = message.get("id").cloned() else { return StatusCode::ACCEPTED.into_response() };
    let params = &message["params"];
    let result = match method {
        "initialize" => {
            let asked = params["protocolVersion"].as_str().unwrap_or_default();
            let version = VERSIONS.iter().find(|v| **v == asked).unwrap_or(&VERSIONS[0]);
            Ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "ps3upload", "title": "PS3Upload", "version": env!("CARGO_PKG_VERSION") },
                "instructions": INSTRUCTIONS,
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": TOOLS.iter().map(schema).collect::<Vec<_>>() })),
        "tools/call" => use_tool(api, params).await,
        _ => return error(id, -32601, "PS3Upload does not have this"),
    };
    match result {
        Ok(result) => Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response(),
        Err(why) => error(id, -32602, &why),
    }
}
