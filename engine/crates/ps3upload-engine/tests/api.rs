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
    tokio::spawn(async move { ps3upload_engine::serve(listener, &state).await });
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
    let (_dir, ps3, at) = start().await;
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
    assert!(ps3upload_engine::serve(listener, &dir.path().join("state")).await.is_err());
}
