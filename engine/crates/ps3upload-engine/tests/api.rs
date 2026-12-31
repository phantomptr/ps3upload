//! The API as the app and as a hostile web page see it.

use std::net::SocketAddr;

use ps3upload_fake::FakePs3;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

async fn start() -> (tempfile::TempDir, FakePs3, SocketAddr) {
    let dir = tempfile::tempdir().unwrap();
    let ps3 = FakePs3::start(&dir.path().join("ps3")).await.unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(
        async move { ps3upload_engine::serve(listener, &state, Default::default()).await },
    );
    (dir, ps3, addr)
}

async fn ask(at: SocketAddr, line: &str, extra: &str, body: Option<Value>) -> (u16, String) {
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let host = if extra.contains("Host:") { "" } else { "Host: 127.0.0.1\r\n" };
    let request = format!(
        "{line} HTTP/1.1\r\n{host}{extra}Connection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let mut stream = TcpStream::connect(at).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.unwrap();
    let code = answer.split(' ').nth(1).unwrap().parse().unwrap();
    (code, answer.split_once("\r\n\r\n").unwrap().1.to_string())
}

async fn json(at: SocketAddr, line: &str, body: Option<Value>) -> Value {
    let (code, text) = ask(at, line, "", body).await;
    assert_eq!(code, 200, "{line}: {text}");
    serde_json::from_str(&text).unwrap()
}

#[tokio::test]
async fn the_app() {
    let (dir, ps3, at) = start().await;
    let input = json!({ "host": "127.0.0.1", "ftp_port": ps3.ftp.port(),
        "http_port": ps3.http.port(), "password": "secret" });
    let added = json(at, "POST /api/consoles", Some(input.clone())).await;
    let id = added["id"].as_str().unwrap();
    assert_eq!(added["has_password"], true);
    assert!(!ask(at, "GET /api/consoles", "", None).await.1.contains("secret"));
    assert_eq!(ask(at, "POST /api/consoles", "", Some(input)).await.0, 400);

    let status = json(at, &format!("GET /api/consoles/{id}/status"), None).await;
    assert_eq!(status["webman"], "1.47.50h MOD");
    assert_eq!(status["firmware"], "4.93 PEX Cobra 8.5");
    assert_eq!(status["sensors"]["cpu_c"], 61);
    assert_eq!(status["game"], Value::Null);
    assert_eq!(status["volumes"].as_array().unwrap().len(), 2);

    let base = format!("/api/consoles/{id}");
    assert_eq!(
        json(at, &format!("GET {base}/run"), None).await,
        json!({ "last": null, "used": [] })
    );
    let here = dir.path().to_string_lossy().into_owned();
    for _ in 0..2 {
        let new = json!({ "path": here, "name": "PS3Upload saves" });
        let made = json(at, "POST /api/local/mkdir", Some(new)).await;
        assert!(std::path::Path::new(made["path"].as_str().unwrap()).is_dir());
    }
    for name in ["../out", "", ".hidden", "a/b"] {
        let new = json!({ "path": here, "name": name });
        assert_eq!(ask(at, "POST /api/local/mkdir", "", Some(new)).await.0, 400, "{name}");
    }
    assert_eq!(ask(at, "POST /api/window", "", Some(json!({ "close": true }))).await.0, 400);
    let new = json!({ "path": "/dev_hdd0/packages/New" });
    json(at, &format!("POST {base}/mkdir"), Some(new)).await;
    let list = json(at, &format!("GET {base}/files?path=/dev_hdd0/packages"), None).await;
    assert_eq!(list["entries"][0]["name"], "New");
    let list = json(at, &format!("GET {base}/files?path=/dev_hdd0"), None).await;
    assert_eq!(list["entries"][0]["can_change"], false); // game
    let to = json!({ "from": "/dev_hdd0/packages/New", "to": "/dev_hdd0/packages/Old" });
    json(at, &format!("POST {base}/rename"), Some(to)).await;
    for (path, code) in [
        ("/dev_hdd0", 400),
        ("/dev_hdd0/game", 400),
        ("/dev_flash/vsh", 400),
        ("/dev_hdd0/packages/../game", 400),
        ("/dev_hdd0/packages/Old", 200),
    ] {
        let line = format!("POST {base}/delete");
        assert_eq!(ask(at, &line, "", Some(json!({ "path": path }))).await.0, code, "{path}");
    }
    assert!(ps3.local("/dev_hdd0/game").is_dir());
    assert!(!ps3.local("/dev_hdd0/packages/Old").exists());
}

#[tokio::test]
async fn a_game_folder_can_be_inspected_and_converted() {
    let (dir, _ps3, at) = start().await;
    let root = dir.path().join("Game Disc");
    let game = root.join("PS3_GAME");
    std::fs::create_dir_all(game.join("USRDIR/data")).unwrap();
    let sfo = sfo(&[
        ("CATEGORY", "DG"),
        ("TITLE", "My Disc Game"),
        ("TITLE_ID", "TEST00001"),
        ("VERSION", "01.02"),
    ]);
    std::fs::write(game.join("PARAM.SFO"), &sfo).unwrap();
    std::fs::write(game.join("USRDIR/EBOOT.BIN"), sce(8, 0x8000)).unwrap();
    std::fs::write(game.join("USRDIR/data/a.bin"), b"asset").unwrap();
    std::fs::create_dir_all(root.join("PS3_UPDATE/PS3")).unwrap();
    std::fs::write(root.join("PS3_UPDATE/PS3/PS3UPDAT.PUP"), b"firmware").unwrap();
    std::fs::create_dir_all(root.join("PS3_CONTENT/VIDEODIR")).unwrap();
    std::fs::write(root.join("PS3_CONTENT/VIDEODIR/a.mp4"), b"video").unwrap();
    let extra = root.join("PS3_EXTRA/D001");
    std::fs::create_dir_all(&extra).unwrap();
    std::fs::write(
        extra.join("PARAM.SFX"),
        b"<paramsfo><param key=\"TITLE\">All DLC Pack</param></paramsfo>",
    )
    .unwrap();
    std::fs::write(
        extra.join("DATA000.PKG"),
        ps3upload_core::pkg::write(
            "UP0001-TEST00001_00-0000000000000000",
            4,
            &[("PARAM.SFO", &sfo)],
        ),
    )
    .unwrap();

    let found = json(at, "POST /api/game-folders/inspect", Some(json!({"path": root}))).await;
    assert_eq!(found["title_id"], "TEST00001");
    assert_eq!(found["title"], "My Disc Game");
    assert_eq!(found["files"], 3);
    assert_eq!(found["eboot_home_ready"], true);
    assert_eq!(found["extras"][0]["kind"], "dlc");
    assert_eq!(found["extras"][0]["title"], "All DLC Pack");
    assert_eq!(found["omitted"].as_array().unwrap().len(), 2);

    assert_eq!(json(at, "GET /api/game-folders/package", None).await, Value::Null);
    json(at, "POST /api/game-folders/package", Some(json!({"path": game, "out_dir": dir.path()})))
        .await;
    let built = loop {
        let now = json(at, "GET /api/game-folders/package", None).await;
        if now["state"] != "running" {
            assert_eq!(now["state"], "done", "{now}");
            break now["package"].clone();
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    };
    json(at, "DELETE /api/game-folders/package", None).await;
    assert_eq!(json(at, "GET /api/game-folders/package", None).await, Value::Null);
    let path = std::path::PathBuf::from(built["path"].as_str().unwrap());
    assert!(path.is_file());
    assert_eq!(built["title_id"], "TEST00001");
    let package =
        ps3upload_core::pkg::Package::read(&mut std::fs::File::open(&path).unwrap()).unwrap();
    assert_eq!((package.folder.as_str(), package.content_type), ("TEST00001", 5));
    assert_eq!(
        package.sfo.as_deref().and_then(|s| ps3upload_core::pkg::sfo_text(s, "CATEGORY")),
        Some("HG".into())
    );
    assert_eq!(
        ps3upload_core::pkg::sfo_text(&std::fs::read(game.join("PARAM.SFO")).unwrap(), "CATEGORY"),
        Some("DG".into())
    );
}

#[tokio::test]
async fn a_disc_only_executable_needs_a_patch_package_before_import() {
    let (dir, ps3, at) = start().await;
    let console = json(
        at,
        "POST /api/consoles",
        Some(json!({
            "host": "127.0.0.1",
            "ftp_port": ps3.ftp.port(),
            "http_port": ps3.http.port(),
            "helper_port": 9140
        })),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let root = dir.path().join("Disc Only");
    let game = root.join("PS3_GAME");
    std::fs::create_dir_all(game.join("USRDIR")).unwrap();
    let sfo = sfo(&[
        ("CATEGORY", "DG"),
        ("TITLE", "Disc Only"),
        ("TITLE_ID", "TEST00002"),
        ("VERSION", "01.00"),
    ]);
    std::fs::write(game.join("PARAM.SFO"), &sfo).unwrap();
    std::fs::write(game.join("USRDIR/EBOOT.BIN"), sce(4, 0x1c)).unwrap();
    let patch = root.join("PS3_EXTRA/D004");
    std::fs::create_dir_all(&patch).unwrap();
    std::fs::write(
        patch.join("PARAM.SFX"),
        b"<paramsfo><param key=\"TITLE\">Executable for CFW</param></paramsfo>",
    )
    .unwrap();
    std::fs::write(
        patch.join("DATA000.pkg"),
        ps3upload_core::pkg::write(
            "CUSTOM-INSTALLER_00-0000000000000000",
            9,
            &[("../../dev_hdd0/game/TEST00002/USRDIR/EBOOT.BIN", &sce(8, 0x8000))],
        ),
    )
    .unwrap();

    let found = json(at, "POST /api/game-folders/inspect", Some(json!({"path": root}))).await;
    assert_eq!(found["eboot_home_ready"], false);
    assert_eq!(found["extras"][0]["has_eboot"], true);
    assert_eq!(found["extras"][0]["home_ready_eboot"], true);
    assert_eq!(
        ask(
            at,
            "POST /api/game-folders/package",
            "",
            Some(json!({"path": root, "out_dir": dir.path()}))
        )
        .await
        .0,
        400
    );
    assert_eq!(
        ask(
            at,
            "POST /api/game-folders/import",
            "",
            Some(json!({"console": console, "path": root}))
        )
        .await
        .0,
        400
    );
    assert!(json(at, "GET /api/transfers", None).await.as_array().unwrap().is_empty());
    // A game that is there is only replaced when the person says so.
    let mut order =
        json!({"console": console, "path": root, "extras": ["PS3_EXTRA/D004/DATA000.pkg"]});
    std::fs::create_dir_all(ps3.local("/dev_hdd0/game/TEST00002")).unwrap();
    let (code, why) = ask(at, "POST /api/game-folders/import", "", Some(order.clone())).await;
    assert_eq!(code, 409, "{why}");
    assert!(why.contains("on this PS3 already"), "{why}");
    assert!(json(at, "GET /api/transfers", None).await.as_array().unwrap().is_empty());
    order["replace"] = json!(true);
    let imported = json(at, "POST /api/game-folders/import", Some(order)).await;
    assert_eq!(imported.as_array().unwrap().len(), 2);
    assert_eq!(imported[0]["options"]["install"], true);
    assert!(imported[0]["source"].as_str().unwrap().ends_with("PS3_GAME"));
    assert!(imported[1]["source"].as_str().unwrap().ends_with("DATA000.pkg"));
    // The add-on waits for the game, which this pretend PS3 does not take, and is cancelled with it.
    let game = imported[0]["id"].as_str().unwrap();
    let state = |all: &Value| (all[0]["status"].clone(), all[1]["status"].clone());
    let all = loop {
        let all = json(at, "GET /api/transfers", None).await;
        if all[0]["status"] == "failed" && all[1]["status"] != "queued" {
            break all;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    };
    assert_eq!(state(&all), (json!("failed"), json!("paused")), "{all}");
    assert_eq!(all[1]["message"], "Starts when the game itself is there");
    // Going on with the add-on goes on with its game first, which fails again.
    let extra = all[1]["id"].as_str().unwrap();
    json(at, &format!("POST /api/transfers/{extra}/resume"), None).await;
    assert_ne!(json(at, "GET /api/transfers", None).await[0]["finished"], all[0]["finished"]);
    for _ in 0..100 {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let all = json(at, "GET /api/transfers", None).await;
        assert!(!["running", "done"].contains(&all[1]["status"].as_str().unwrap()), "{all}");
        if all[0]["status"] == "failed" && all[1]["status"] == "paused" {
            break;
        }
    }
    json(at, &format!("POST /api/transfers/{game}/cancel"), None).await;
    let all = json(at, "GET /api/transfers", None).await;
    assert_eq!(state(&all), (json!("cancelled"), json!("cancelled")), "{all}");
}

#[tokio::test]
async fn only_pictures_are_saved_as_pictures() {
    let (_dir, _ps3, at) = start().await;
    // More than the usual 2 MB is read, and then it is no picture. A real one would go into Downloads.
    let (code, why) = ask(at, "POST /api/captures", "", Some(json!("x".repeat(3 << 20)))).await;
    assert_eq!((code, why.contains("not a PNG")), (400, true), "{why}");
    let (code, why) = ask(at, "POST /api/captures", "", None).await;
    assert_eq!((code, why.contains("not a PNG")), (400, true), "{why}");
}

/// As on a phone, where other apps reach this address too.
#[tokio::test]
async fn an_engine_with_a_key() {
    let dir = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = listener.local_addr().unwrap();
    let state = dir.path().join("state");
    let access = ps3upload_engine::access::Access::with_key("k3y".into());
    tokio::spawn(async move { ps3upload_engine::serve(listener, &state, access).await });
    for path in ["/", "/icon.svg", "/api/version", "/api/local", "/api/transfers", "/?key=wrong"] {
        let (code, text) = ask(at, &format!("GET {path}"), "", None).await;
        assert_eq!(code, 403, "{path}: {text}");
    }
    assert_eq!(ask(at, "POST /mcp", "", Some(json!({}))).await.0, 403);
    assert_eq!(ask(at, "GET /?key=k3y", "", None).await.0, 303);
    let cookie = "Cookie: ps3upload-key=k3y\r\n";
    let (code, text) = ask(at, "GET /api/version", cookie, None).await;
    assert_eq!(code, 200);
    assert!(text.contains("\"private\":true"), "{text}");
}

#[tokio::test]
async fn other_web_pages_are_refused() {
    let (_dir, _ps3, at) = start().await;
    for extra in [
        "Host: evil.com\r\n",
        "Origin: https://evil.com\r\n",
        "Origin: null\r\n",
        "Origin: http://localhost:3000\r\n",
        "Sec-Fetch-Site: cross-site\r\n",
    ] {
        assert_eq!(ask(at, "GET /api/local", extra, None).await.0, 403, "{extra}");
        assert_eq!(ask(at, "POST /api/discover", extra, None).await.0, 403, "{extra}");
    }
    assert_eq!(ask(at, "GET /api/local", "Origin: http://127.0.0.1\r\n", None).await.0, 200);
    assert_eq!(ask(at, "GET /api/nothing", "", None).await.0, 404);
}

#[tokio::test]
async fn leaves_a_restarting_ps3_alone() {
    let (_dir, ps3, at) = start().await;
    let input =
        json!({ "host": "127.0.0.1", "ftp_port": ps3.ftp.port(), "http_port": ps3.http.port() });
    let added = json(at, "POST /api/consoles", Some(input)).await;
    let base = format!("/api/consoles/{}", added["id"].as_str().unwrap());
    json(at, &format!("POST {base}/power"), Some(json!({ "action": "restart" }))).await;
    let asked = ps3.log().len();
    assert_eq!(ask(at, &format!("GET {base}/status"), "", None).await.0, 503);
    assert_eq!(ps3.log().len(), asked);
}

#[tokio::test]
async fn two_engines_do_not_share_their_files() {
    let (dir, _ps3, at) = start().await;
    json(at, "GET /api/version", None).await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    assert!(ps3upload_engine::serve(listener, &dir.path().join("state"), Default::default())
        .await
        .is_err());
}

async fn mcp(at: SocketAddr, method: &str, params: Value) -> Value {
    let message = json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params });
    let answer = json(at, "POST /mcp", Some(message)).await;
    assert_eq!(answer["id"], 7);
    answer
}

async fn tool(at: SocketAddr, name: &str, arguments: Value) -> (bool, Value) {
    let answer = mcp(at, "tools/call", json!({ "name": name, "arguments": arguments })).await;
    let text = answer["result"]["content"][0]["text"].as_str().unwrap().to_string();
    let value = serde_json::from_str(&text).unwrap_or(Value::String(text));
    (answer["result"]["isError"] == false, value)
}

#[tokio::test]
async fn assistants() {
    let (dir, ps3, at) = start().await;
    let hello = mcp(at, "initialize", json!({ "protocolVersion": "2025-03-26" })).await;
    assert_eq!(hello["result"]["protocolVersion"], "2025-03-26");
    let hello = mcp(at, "initialize", json!({ "protocolVersion": "1999-01-01" })).await;
    assert_eq!(hello["result"]["protocolVersion"], "2025-11-25");
    let note = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
    assert_eq!(ask(at, "POST /mcp", "", Some(note)).await, (202, String::new()));
    assert_eq!(ask(at, "GET /mcp", "", None).await.0, 405);
    assert_eq!(ask(at, "DELETE /mcp", "", None).await.0, 204);
    assert_eq!(mcp(at, "roots/list", json!({})).await["error"]["code"], -32601);

    let list = mcp(at, "tools/list", json!({})).await;
    for t in list["result"]["tools"].as_array().unwrap() {
        let name = t["name"].as_str().unwrap();
        assert!(
            !(t["annotations"]["readOnlyHint"] == true
                && t["annotations"]["destructiveHint"] == true)
        );
        // Every one of them leads somewhere: a missing address would say "No such".
        let needed = t["inputSchema"]["required"].as_array().unwrap();
        let any = |name: &Value| {
            let name = name.as_str().unwrap();
            let kind = &t["inputSchema"]["properties"][name];
            let value = match kind["type"].as_str().unwrap() {
                "boolean" => true.into(),
                "array" => json!(["/dev_hdd0/home/00000001/savedata/x"]),
                _ if name == "path" && t["name"].as_str().unwrap().starts_with("api_") => {
                    "/api/version".into()
                }
                _ => kind["enum"][0].as_str().unwrap_or("pause").into(),
            };
            (name.to_string(), value)
        };
        let args: serde_json::Map<_, _> = needed.iter().map(any).collect();
        // These look on the network, and write into the Downloads folder.
        if !["consoles_find", "bug_report"].contains(&name) {
            let (_, said) = tool(at, name, args.into()).await;
            let said = said.to_string();
            // The tests share one log: what the others were refused on purpose is in it.
            assert!(
                name == "engine_log"
                    || !said.contains("No such a") && !said.contains("There is no GET"),
                "{name}: {said}"
            );
        }
    }

    let input =
        json!({ "host": "127.0.0.1", "ftp_port": ps3.ftp.port(), "http_port": ps3.http.port() });
    let id = json(at, "POST /api/consoles", Some(input)).await["id"].clone();
    let (ok, all) = tool(at, "consoles_list", json!({})).await;
    assert!(ok && all.as_array().unwrap().iter().any(|c| c["id"] == id));
    std::fs::write(dir.path().join("a b.txt"), "hello").unwrap();
    let send = json!({ "console": id, "path_here": dir.path().join("a b.txt"), "into": "/dev_hdd0/packages" });
    assert!(tool(at, "send", send).await.0);
    let (ok, waited) = tool(at, "transfers_wait", json!({ "wait_seconds": 20 })).await;
    assert!(ok && waited["finished"] == true, "{waited}");
    let (_, list) = tool(at, "transfers_list", json!({ "console": id })).await;
    assert_eq!(list[0]["status"], "done");
    let (_, list) = tool(at, "transfers_list", json!({ "open": true })).await;
    assert_eq!(list, json!([]));
    let (ok, why) = tool(at, "transfers_wait", json!({ "transfer": "nothing" })).await;
    assert!(!ok && why.as_str().unwrap().contains("transfers_list"), "{why}");
    let (ok, list) =
        tool(at, "files_list", json!({ "console": id, "path": "/dev_hdd0/packages" })).await;
    assert!(ok && list["entries"][0]["name"] == "a b.txt", "{list}");
    // The same rules as everywhere.
    let (ok, why) =
        tool(at, "files_delete", json!({ "console": id, "path": "/dev_hdd0/game" })).await;
    assert!(!ok && ps3.local("/dev_hdd0/game").is_dir(), "{why}");
    for wrong in [
        json!({ "path": "/dev_hdd0/x" }),
        json!({ "console": 5, "path": "/dev_hdd0/x" }),
        json!({ "console": id, "path": "/dev_hdd0/x", "force": true }),
        json!({ "console": "../consoles", "path": "/dev_hdd0/x" }),
    ] {
        assert!(!tool(at, "files_delete", wrong).await.0);
    }
    let answer = ask(at, "POST /mcp", "", Some(json!([]))).await;
    assert!(answer.1.contains("-32600"), "{answer:?}");
    let two = json!([{ "jsonrpc": "2.0", "id": 1, "method": "ping" }, { "jsonrpc": "2.0", "method": "x" }, { "jsonrpc": "2.0", "id": 2, "method": "ping" }]);
    assert_eq!(json(at, "POST /mcp", Some(two)).await.as_array().unwrap().len(), 2);
    // Neither thousands of them, nor one without an end.
    let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
    let many = ask(at, "POST /mcp", "", Some(json!(vec![ping; 33]))).await;
    assert_eq!(many.0, 400, "{}", many.1);
    let long = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping", "params": { "x": "y".repeat(600 << 10) } });
    assert_eq!(ask(at, "POST /mcp", "", Some(long)).await.0, 413);
}

/// A console that is on the engine's list, with the pretend PS3 behind it.
async fn on_the_list(at: SocketAddr, ps3: &FakePs3) -> String {
    let input = json!({ "host": "127.0.0.1", "name": "Living room", "ftp_port": ps3.ftp.port(), "http_port": ps3.http.port() });
    json(at, "POST /api/consoles", Some(input)).await["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn assistants_reach_the_rest_of_the_api() {
    let (_dir, ps3, at) = start().await;
    let id = on_the_list(at, &ps3).await;
    let (ok, found) = tool(at, "api_catalog", json!({ "search": "folder PS3 makes" })).await;
    assert!(ok && found["routes"][0]["path"] == "/api/consoles/{id}/mkdir", "{found}");
    let which = json!({ "method": "POST", "path": "/api/consoles/{id}/mkdir" });
    let (ok, about) = tool(at, "api_describe", which).await;
    assert!(ok && about["operation"]["requestBody"].is_object(), "{about}");
    let request = async |method: &str, path: &str, query: Value, body: Value| {
        let call = json!({ "method": method, "path": path, "query": query, "body": body });
        tool(at, "api_request", call).await
    };
    let base = format!("/api/consoles/{id}");
    let new = json!({ "path": "/dev_hdd0/packages/a b" });
    assert!(request("POST", &format!("{base}/mkdir"), json!({}), new).await.0);
    let folder = json!({ "path": "/dev_hdd0/packages" });
    let (ok, list) = request("GET", &format!("{base}/files"), folder, json!({})).await;
    assert!(ok && list["entries"][0]["name"] == "a b", "{list}");
    for (method, path, query, body, says) in [
        ("GET", "/api/nothing", json!({}), json!({}), "api_catalog"),
        ("GET", "/mcp", json!({}), json!({}), "/api/"),
        ("GET", "/api/version?x=1", json!({}), json!({}), "query"),
        ("GET", "/api/consoles/{id}/games", json!({}), json!({}), "{names}"),
        ("POST", &format!("{base}/mkdir"), json!({}), json!({}), "\"path\""),
        (
            "POST",
            &format!("{base}/power"),
            json!({}),
            json!({ "action": "melt" }),
            "restart, shutdown",
        ),
        ("GET", "/api/log", json!({ "lines": "many" }), json!({}), "1 to 1000"),
        // The person's own, and what makes the PS3 this one.
        ("PUT", "/api/mcp/access", json!({}), json!({ "read_only": false }), "Not for assistants"),
        ("GET", "/api/mcp/calls", json!({}), json!({}), "Not for assistants"),
        ("POST", "/api/mcp/agents/codex", json!({}), json!({}), "Not for assistants"),
        ("GET", &format!("{base}/remote-play/pairing"), json!({}), json!({}), "Not for assistants"),
        ("GET", &format!("{base}/play"), json!({}), json!({}), "WebSocket"),
        (
            "POST",
            "/api/transfers",
            json!({}),
            json!({ "kind": "download", "console": id, "source": "/dev_flash2/etc/xRegistry.sys", "into": "/" }),
            "own settings",
        ),
    ] {
        let (ok, why) = request(method, path, query, body).await;
        assert!(!ok && why.as_str().unwrap().contains(says), "{method} {path}: {why}");
    }
    for (name, args) in [
        (
            "fetch",
            json!({ "console": id, "path": "/dev_hdd0/home/00000001/exdata", "into_here": "/" }),
        ),
        (
            "copy_on_ps3",
            json!({ "console": id, "path": "/dev_flash2/etc", "into": "/dev_hdd0/packages" }),
        ),
        (
            "files_rename",
            json!({ "console": id, "from": "/dev_hdd0/tmp/ps3upload/xRegistry.1.sys", "to": "/dev_hdd0/packages/a" }),
        ),
    ] {
        let (ok, why) = tool(at, name, args).await;
        assert!(!ok && why.as_str().unwrap().contains("own settings"), "{name}: {why}");
    }
    let document = json(at, "GET /api/openapi.json", None).await;
    assert!(document["paths"]["/api/consoles/{id}/mkdir"]["post"].is_object());
    // The log has neither the PS3's name nor its address.
    let (ok, log) = tool(at, "engine_log", json!({ "lines": 1000 })).await;
    assert!(ok && !log.to_string().contains("Living room"), "{log}");
}

#[tokio::test]
async fn the_person_decides_what_assistants_may() {
    let (dir, ps3, at) = start().await;
    let id = on_the_list(at, &ps3).await;
    let access = |read_only: bool| Some(json!({ "read_only": read_only }));
    let count = async || {
        mcp(at, "tools/list", json!({})).await["result"]["tools"].as_array().unwrap().len()
    };
    let all = count().await;
    assert_eq!(json(at, "GET /api/mcp/access", None).await["read_only"], false);
    assert_eq!(json(at, "PUT /api/mcp/access", access(true)).await["read_only"], true);
    assert!(count().await < all);
    let new = json!({ "console": id, "path": "/dev_hdd0/packages/x" });
    let (ok, why) = tool(at, "files_make_folder", new.clone()).await;
    assert!(!ok && why.as_str().unwrap().contains("only look"), "{why}");
    let raw = json!({ "method": "POST", "path": format!("/api/consoles/{id}/mkdir"), "body": { "path": "/dev_hdd0/packages/x" } });
    assert!(!tool(at, "api_request", raw).await.0);
    assert!(!ps3.local("/dev_hdd0/packages/x").exists());
    let look =
        json!({ "method": "POST", "path": "/api/local/size", "body": { "paths": [dir.path()] } });
    assert!(tool(at, "api_request", look).await.0 && tool(at, "consoles_list", json!({})).await.0);
    let hello =
        mcp(at, "initialize", json!({ "clientInfo": { "name": "tester", "version": "3" } })).await;
    assert!(hello["result"]["instructions"].as_str().unwrap().contains("may only look"));
    json(at, "PUT /api/mcp/access", access(false)).await;
    assert!(tool(at, "files_make_folder", new).await.0);
    assert!(ps3.local("/dev_hdd0/packages/x").is_dir());

    let done = json(at, "GET /api/mcp/calls", None).await;
    assert_eq!(done["client"]["name"], "tester");
    let calls = done["calls"].as_array().unwrap();
    assert_eq!(
        (&calls[0]["tool"], &calls[0]["result"]),
        (&json!("files_make_folder"), &json!("done"))
    );
    assert_eq!(calls[0]["target"], "/dev_hdd0/packages/x");
    assert!(calls.iter().any(|c| c["result"] == "refused"));
    // Other pages do not get to it.
    let evil = "Origin: https://evil.com\r\n";
    assert_eq!(ask(at, "PUT /api/mcp/access", evil, access(false)).await.0, 403);
    let (code, _) = ask(at, "PUT /api/mcp/access", "", Some(json!({ "read": true }))).await;
    assert_eq!(code, 422);
    // Setting assistants up is for the page of this computer; nothing is run for another name.
    let there = "Host: ps3.local\r\n";
    assert_eq!(ask(at, "GET /api/mcp/agents", there, None).await.0, 403);
    assert_eq!(json(at, "GET /api/mcp/agents", None).await["can"], false);
    assert_eq!(ask(at, "POST /api/mcp/agents/codex", "", None).await.0, 403);
    let here = format!("Host: 127.0.0.1:{}\r\n", at.port());
    assert_eq!(ask(at, "POST /api/mcp/agents/sh", &here, None).await.0, 502);
}

/// 2026-07-28: no handshake, and an app that can show a question is asked before something is lost.
#[tokio::test]
async fn assistants_of_the_newer_kind() {
    let (_dir, ps3, at) = start().await;
    let id = on_the_list(at, &ps3).await;
    let say = async |method: &str, mut params: Value, headers: &str| {
        params["_meta"] = json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": { "elicitation": {} },
        });
        let message = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let headers =
            format!("MCP-Protocol-Version: 2026-07-28\r\nMcp-Method: {method}\r\n{headers}");
        let (code, text) = ask(at, "POST /mcp", &headers, Some(message)).await;
        (code, serde_json::from_str::<Value>(&text).unwrap())
    };
    let (code, hello) = say("server/discover", json!({}), "").await;
    assert_eq!((code, &hello["result"]["resultType"]), (200, &json!("complete")));
    assert_eq!(hello["result"]["ttlMs"], 0);
    let (code, answer) =
        say("tools/call", json!({ "name": "power" }), "Mcp-Name: message\r\n").await;
    assert_eq!((code, &answer["error"]["code"]), (400, &json!(-32020)));
    assert_eq!(say("roots/list", json!({}), "").await.0, 404);
    let old = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
    let version = "MCP-Protocol-Version: 1999-01-01\r\n";
    assert_eq!(ask(at, "POST /mcp", version, Some(old)).await.0, 400);

    let file = ps3.local("/dev_hdd0/packages/x.txt");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, "x").unwrap();
    let delete = json!({ "name": "files_delete", "arguments": { "console": id, "path": "/dev_hdd0/packages/x.txt" } });
    let name = "Mcp-Name: files_delete\r\n";
    let answered = async |answer: Value| {
        let (_, asked) = say("tools/call", delete.clone(), name).await;
        assert_eq!(asked["result"]["resultType"], "input_required");
        let text = asked["result"]["inputRequests"]["confirm"]["params"]["message"].to_string();
        assert!(text.contains("Living room") && text.contains("x.txt"), "{text}");
        assert!(file.exists());
        // Nobody reads faster.
        tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
        let mut again = delete.clone();
        again["requestState"] = asked["result"]["requestState"].clone();
        again["inputResponses"] = json!({ "confirm": answer });
        say("tools/call", again, name).await.1["result"].clone()
    };
    let no = answered(json!({ "action": "decline" })).await;
    assert!(no["isError"] == true && file.exists(), "{no}");
    let yes = answered(json!({ "action": "accept", "content": { "confirm": true } })).await;
    assert!(yes["isError"] == false && !file.exists(), "{yes}");
}

#[tokio::test]
async fn assistants_read_and_begin() {
    let (_dir, ps3, at) = start().await;
    let id = on_the_list(at, &ps3).await;
    let list = mcp(at, "resources/list", json!({})).await;
    for one in list["result"]["resources"].as_array().unwrap() {
        let read = mcp(at, "resources/read", json!({ "uri": one["uri"] })).await;
        let text = read["result"]["contents"][0]["text"].as_str().unwrap();
        assert!(serde_json::from_str::<Value>(text).unwrap().is_object());
    }
    let uri = format!("ps3upload://consoles/{id}/status");
    let read = mcp(at, "resources/read", json!({ "uri": uri })).await;
    assert!(read["result"]["contents"][0]["text"].as_str().unwrap().contains("volumes"));
    let read = mcp(at, "resources/read", json!({ "uri": "file:///etc/passwd" })).await;
    assert_eq!(read["error"]["code"], -32602);
    let prompts = mcp(at, "prompts/list", json!({})).await;
    assert!(prompts["result"]["prompts"].as_array().unwrap().len() > 3);
    let (ok, health) = tool(at, "console_health", json!({ "console": id })).await;
    assert!(ok && health["findings"].as_array().unwrap().len() > 2, "{health}");
    let (ok, why) = tool(at, "console_status", json!({ "console": "gone" })).await;
    assert!(!ok && why.as_str().unwrap().contains("consoles_list"), "{why}");
}

/// Claude Desktop starts a program and talks to its input and output.
#[tokio::test]
async fn the_bridge() {
    let (_dir, _ps3, at) = start().await;
    #[derive(Clone, Default)]
    struct Kept(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);
    impl std::io::Write for Kept {
        fn write(&mut self, part: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend(part);
            Ok(part.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let through = async |to: String, lines: &'static str| {
        let kept = Kept::default();
        let output = kept.clone();
        let carry = move || ps3upload_engine::bridge::carry(&to, lines.as_bytes(), output);
        tokio::task::spawn_blocking(carry).await.unwrap().unwrap();
        let text = String::from_utf8(kept.0.lock().unwrap().clone()).unwrap();
        text.lines().map(|l| serde_json::from_str(l).unwrap()).collect::<Vec<Value>>()
    };
    let lines = concat!(
        r#"{"jsonrpc":"2.0","id":7,"method":"initialize","params":{}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        "\n\nnot json\n",
    );
    let answers = through(at.to_string(), lines).await;
    assert_eq!(answers.len(), 2, "{answers:?}");
    let hello = answers.iter().find(|a| a["id"] == 7).unwrap();
    assert_eq!(hello["result"]["serverInfo"]["name"], "ps3upload");
    assert!(answers.iter().any(|a| a["error"]["code"] == -32700));
    // Nobody is there.
    let free = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    let answers = through(free.to_string(), lines).await;
    let why = answers.iter().find(|a| a["id"] == 7).unwrap()["error"]["message"].to_string();
    assert!(why.contains("not open"), "{why}");
}

#[tokio::test]
async fn other_web_pages_cannot_use_the_assistants_way() {
    let (_dir, _ps3, at) = start().await;
    let list = || Some(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }));
    for extra in [
        "Origin: https://example.com\r\n",
        "Origin: null\r\n",
        "Host: example.com\r\n",
        "Sec-Fetch-Site: cross-site\r\n",
    ] {
        assert_eq!(ask(at, "POST /mcp", extra, list()).await.0, 403, "{extra}");
    }
}

/// A browser on another computer, or a phone: its page has the file, not where it is.
#[tokio::test]
async fn a_file_handed_over() {
    let (dir, ps3, at) = start().await;
    let inbox = dir.path().join("state/inbox");
    let hand = async |name: &str, bytes: &str| {
        let mut stream = TcpStream::connect(at).await.unwrap();
        let request = format!(
            "POST /api/inbox?name={name} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{bytes}",
            bytes.len()
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        let body = answer.split_once("\r\n\r\n").unwrap().1.to_string();
        (answer.split(' ').nth(1).unwrap().parse::<u16>().unwrap(), body)
    };
    for name in ["..", "a%2Fb", "..%5Cb", "", "a%00b", "C%3Ab"] {
        assert_eq!(hand(name, "x").await.0, 400, "{name}");
    }
    let (code, text) = hand("My%20file.txt", "hello PS3").await;
    assert_eq!(code, 200, "{text}");
    let taken: Value = serde_json::from_str(&text).unwrap();
    assert_eq!((&taken["name"], &taken["size"]), (&json!("My file.txt"), &json!(9)));
    let here = std::path::PathBuf::from(taken["path"].as_str().unwrap());
    assert_eq!(std::fs::read_to_string(&here).unwrap(), "hello PS3");

    let input =
        json!({ "host": "127.0.0.1", "ftp_port": ps3.ftp.port(), "http_port": ps3.http.port() });
    let id = json(at, "POST /api/consoles", Some(input)).await["id"].clone();
    let send =
        json!({ "kind": "upload", "console": id, "source": here, "into": "/dev_hdd0/packages" });
    json(at, "POST /api/transfers", Some(send)).await;
    for _ in 0..200 {
        if json(at, "GET /api/transfers", None).await[0]["status"] == "done" && !here.exists() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let there = dir.path().join("ps3/dev_hdd0/packages/My file.txt");
    assert_eq!(std::fs::read_to_string(there).unwrap(), "hello PS3");
    assert!(std::fs::read_dir(&inbox).unwrap().next().is_none(), "it is not needed any more");
}

/// Handed over and never sent: gone at the next start. A paused transfer keeps its file.
#[tokio::test]
async fn handed_over_and_forgotten() {
    use ps3upload_engine::{inbox, jobs, store};
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path();
    let queue = jobs::Queue::open(state, std::sync::Arc::new(store::Consoles::open(state)));
    let (kept, _) = inbox::take(queue.inbox(), "kept.pkg", "1".into()).await.unwrap();
    let (lost, _) = inbox::take(queue.inbox(), "lost.pkg", "2".into()).await.unwrap();
    let source = kept.to_string_lossy().into_owned();
    let job =
        queue.add(jobs::Kind::Upload, "x".into(), source, "/dev_hdd0/a".into(), Default::default());
    drop(queue);
    let queue = jobs::Queue::open(state, std::sync::Arc::new(store::Consoles::open(state)));
    assert!(kept.exists() && !lost.exists());
    queue.cancel(&job.id).unwrap();
    assert!(!kept.exists());
    // Never anything that did not come this way.
    let own = state.join("own.pkg");
    std::fs::write(&own, "3").unwrap();
    inbox::forget(&queue.inbox(), own.to_str().unwrap());
    assert!(own.exists());
}

fn sce(app_type: u32, flags: u16) -> Vec<u8> {
    let mut out = vec![0u8; 0x90];
    out[..4].copy_from_slice(b"SCE\0");
    out[4..8].copy_from_slice(&2u32.to_be_bytes());
    out[8..10].copy_from_slice(&flags.to_be_bytes());
    out[10..12].copy_from_slice(&1u16.to_be_bytes());
    out[40..48].copy_from_slice(&0x70u64.to_be_bytes());
    out[0x70 + 12..0x70 + 16].copy_from_slice(&app_type.to_be_bytes());
    out
}

/// A PARAM.SFO with these texts.
fn sfo(texts: &[(&str, &str)]) -> Vec<u8> {
    let (mut rows, mut keys, mut values) = (vec![], vec![], vec![]);
    for (key, value) in texts {
        rows.extend((keys.len() as u16).to_le_bytes());
        rows.extend([4, 2]);
        rows.extend((value.len() as u32 + 1).to_le_bytes());
        rows.extend((value.len() as u32 + 1).to_le_bytes());
        rows.extend((values.len() as u32).to_le_bytes());
        keys.extend([key.as_bytes(), b"\0"].concat());
        values.extend([value.as_bytes(), b"\0"].concat());
    }
    let (at, n) = (20 + rows.len() as u32, texts.len() as u32);
    let head = [at, at + keys.len() as u32, n].map(u32::to_le_bytes).concat();
    [b"\0PSF\x01\x01\0\0", &head[..], &rows, &keys, &values].concat()
}

#[tokio::test]
async fn games_and_saves() {
    let (dir, ps3, at) = start().await;
    let hdd = dir.path().join("ps3/dev_hdd0");
    let put = |path: &str, content: &[u8]| {
        let path = hdd.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    };
    let png = b"\x89PNG\r\n\x1a\nrest";
    put(
        "game/NPUB30000/PARAM.SFO",
        &sfo(&[("CATEGORY", "HG"), ("TITLE", "Zed\nGame"), ("VERSION", "01.00")]),
    );
    put("game/NPUB30000/ICON0.PNG", png);
    put(
        "game/BLUS30000/PARAM.SFO",
        &sfo(&[("APP_VER", "01.02"), ("CATEGORY", "GD"), ("TITLE", "A Disc")]),
    );
    put("game/BLUS30000/ICON0.PNG", b"not a picture");
    put("game/NOTHING/x", b"");
    let save = sfo(&[
        ("CATEGORY", "SD"),
        ("SAVEDATA_DIRECTORY", "BLUS30000-1"),
        ("SUB_TITLE", "Level 2"),
        ("TITLE", "A Disc"),
    ]);
    put("home/00000001/savedata/BLUS30000-1/PARAM.SFO", &save);
    put("home/00000001/savedata/BLUS30000-1/DATA", b"now");
    put("home/00000002/savedata/.keep", b"");

    let input =
        json!({ "host": "127.0.0.1", "ftp_port": ps3.ftp.port(), "http_port": ps3.http.port() });
    let id = json(at, "POST /api/consoles", Some(input)).await["id"].as_str().unwrap().to_string();
    let base = format!("/api/consoles/{id}");
    let games = json(at, &format!("GET {base}/games"), None).await;
    let short: Vec<_> = games
        .as_array()
        .unwrap()
        .iter()
        .map(|g| (g["title"].clone(), g["kind"].clone(), g["version"].clone()))
        .collect();
    for want in [
        ("A Disc", "data", json!("01.02")),
        ("NOTHING", "other", Value::Null),
        ("Zed Game", "game", json!("01.00")),
    ] {
        assert!(
            short.contains(&(json!(want.0), json!(want.1), want.2.clone())),
            "{want:?} in {short:?}"
        );
    }
    let get =
        async |path: &str| ask(at, &format!("GET {base}/picture?path={path}"), "", None).await.0;
    assert_eq!(get("/dev_hdd0/game/BLUS30000").await, 404);
    assert_eq!(get("/dev_hdd0/game/NOTHING").await, 404);
    assert_eq!(get("/dev_hdd0/packages").await, 400);

    let list = json(at, &format!("GET {base}/saves"), None).await;
    assert_eq!(list["users"], json!(["00000001", "00000002"]));
    assert_eq!(
        (&list["saves"][0]["title"], &list["saves"][0]["detail"]),
        (&json!("A Disc"), &json!("Level 2"))
    );

    // A backup under another name goes back under its own, and what was there stays on the PS3.
    let backup = dir.path().join("BLUS30000-1 (2)");
    std::fs::create_dir(&backup).unwrap();
    let source = backup.to_str().unwrap();
    let restore = async |user: &str| {
        let body = json!({ "source": source, "user": user });
        ask(at, &format!("POST {base}/saves/restore"), "", Some(body)).await
    };
    assert_eq!(restore("00000001").await.0, 400, "no backup in it");
    std::fs::write(backup.join("PARAM.SFO"), &save).unwrap();
    std::fs::write(backup.join("DATA"), "before").unwrap();
    for no in ["00000009", "../x", ""] {
        assert_eq!(restore(no).await.0, 502, "{no}");
    }
    let (code, text) = restore("00000001").await;
    assert_eq!(code, 200, "{text}");
    let mut said = String::new();
    for _ in 0..200 {
        let job = json(at, "GET /api/transfers", None).await[0].clone();
        if job["status"] == "done" {
            said = job["message"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let kept = said.rsplit(' ').next().unwrap();
    let read =
        |path: &str| std::fs::read_to_string(dir.path().join("ps3").join(&path[1..])).unwrap();
    assert_eq!(read("/dev_hdd0/home/00000001/savedata/BLUS30000-1/DATA"), "before");
    assert_eq!(read(&format!("{kept}/DATA")), "now");

    // A backup that was stopped half way is none.
    let half = dir.path().join("BLUS30000-1.ps3part");
    std::fs::rename(&backup, &half).unwrap();
    let body = json!({ "source": half, "user": "00000001" });
    let (code, why) = ask(at, &format!("POST {base}/saves/restore"), "", Some(body)).await;
    assert!(code == 400 && why.contains("not complete"), "{why}");
}

/// Two users of the PS3 have a save of the same name: "Back up all" keeps both.
#[tokio::test]
async fn backups_of_the_same_name() {
    let (dir, ps3, at) = start().await;
    let input =
        json!({ "host": "127.0.0.1", "ftp_port": ps3.ftp.port(), "http_port": ps3.http.port() });
    let id = json(at, "POST /api/consoles", Some(input)).await["id"].clone();
    for user in ["00000001", "00000002"] {
        let save = ps3.local(&format!("/dev_hdd0/home/{user}/savedata/GAME"));
        std::fs::create_dir_all(&save).unwrap();
        std::fs::write(save.join("DATA"), user).unwrap();
    }
    let into = dir.path().join("backups");
    std::fs::create_dir(&into).unwrap();
    for user in ["00000001", "00000002"] {
        let from = format!("/dev_hdd0/home/{user}/savedata/GAME");
        let get = json!({ "kind": "download", "console": id, "source": from, "into": into });
        json(at, "POST /api/transfers", Some(get)).await;
    }
    for _ in 0..200 {
        let all = json(at, "GET /api/transfers", None).await;
        if all.as_array().unwrap().iter().all(|j| j["status"] == "done") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let read = |name: &str| std::fs::read_to_string(into.join(name).join("DATA")).unwrap();
    assert_eq!((read("GAME").as_str(), read("GAME (2)").as_str()), ("00000001", "00000002"));
    assert_eq!(std::fs::read_dir(&into).unwrap().count(), 2);
}

/// Updating starts the app again: never while something is sent. Without the app around it, not at all.
#[tokio::test]
async fn an_update_waits_for_transfers() {
    let (dir, ps3, at) = start().await;
    assert_eq!(json(at, "GET /api/update", None).await["can"], false);
    assert_eq!(ask(at, "POST /api/update", "", None).await.0, 400);
    let input =
        json!({ "host": "127.0.0.1", "ftp_port": ps3.ftp.port(), "http_port": ps3.http.port() });
    let id = json(at, "POST /api/consoles", Some(input)).await["id"].clone();
    let big = dir.path().join("big.bin");
    std::fs::File::create(&big).unwrap().set_len(1 << 30).unwrap();
    let send =
        json!({ "kind": "upload", "console": id, "source": big, "into": "/dev_hdd0/packages" });
    let job = json(at, "POST /api/transfers", Some(send)).await["id"].clone();
    assert_eq!(ask(at, "POST /api/update", "", None).await.0, 409);
    let job = job.as_str().unwrap();
    json(at, &format!("POST /api/transfers/{job}/cancel"), None).await;
}

#[tokio::test]
async fn how_much_and_how_fast() {
    let (dir, _ps3, at) = start().await;
    let folder = dir.path().join("photos");
    std::fs::create_dir_all(folder.join("deep")).unwrap();
    std::fs::write(folder.join("a"), [0; 700]).unwrap();
    std::fs::write(folder.join("deep/b"), [0; 300]).unwrap();
    std::fs::write(folder.join(".DS_Store"), [0; 50]).unwrap();
    let one = dir.path().join("one");
    std::fs::write(&one, [0; 5]).unwrap();
    let sum = json(at, "POST /api/local/size", Some(json!({ "paths": [folder, one] }))).await;
    assert_eq!(sum, json!({ "bytes": 1005, "files": 3 }));
    let (code, _) = ask(at, "POST /api/local/size", "", Some(json!({ "paths": ["photos"] }))).await;
    assert_eq!(code, 400);
}

#[tokio::test]
async fn the_states_of_a_save_that_were_kept() {
    let (dir, ps3, at) = start().await;
    let id = on_the_list(at, &ps3).await;
    let base = format!("/api/consoles/{id}/saves");
    assert_eq!(json(at, &format!("GET {base}/kept"), None).await, json!([]));
    let folder = dir.path().join("backups");
    std::fs::create_dir(&folder).unwrap();
    let on = json!({ "folder": folder });
    json(at, &format!("POST {base}/auto"), Some(on)).await;
    let name = json(at, "GET /api/consoles", None).await[0]["name"].as_str().unwrap().to_string();
    let save = folder.join(format!("{name} {id}")).join("BLES01234-1 00000001");
    let words = [
        ("CATEGORY", "SD"),
        ("SAVEDATA_DIRECTORY", "BLES01234-1"),
        ("SUB_TITLE", "Level 3"),
        ("TITLE", "A Game"),
    ];
    for state in ["20261201-120000", "20261224-201500"] {
        let inside = save.join(state).join("BLES01234-1");
        std::fs::create_dir_all(&inside).unwrap();
        std::fs::write(inside.join("PARAM.SFO"), sfo(&words)).unwrap();
    }
    // One that never arrived whole.
    std::fs::create_dir_all(save.join("20261225-000000/BLES01234-1")).unwrap();
    let all = json(at, &format!("GET {base}/kept"), None).await;
    let ours: Vec<_> =
        all.as_array().unwrap().iter().filter(|k| k["name"] == "BLES01234-1").collect();
    assert_eq!(ours.len(), 1, "{all}");
    assert_eq!(
        (&ours[0]["title"], &ours[0]["detail"], &ours[0]["user"]),
        (&json!("A Game"), &json!("Level 3"), &json!("00000001"))
    );
    let states = ours[0]["states"].as_array().unwrap();
    let times: Vec<_> = states.iter().map(|s| s["at"].as_str().unwrap()).collect();
    assert_eq!(times, ["20261224201500", "20261201120000"]);
    assert!(states[0]["path"].as_str().unwrap().ends_with("BLES01234-1"));
}
