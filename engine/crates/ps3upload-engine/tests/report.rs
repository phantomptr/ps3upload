//! The bug report, in a process of its own: its folder comes from the environment.

use std::sync::Arc;

use ps3upload_engine::{jobs::Queue, log, report, store};

#[tokio::test]
async fn tells_nothing_private() {
    let dir = tempfile::tempdir().unwrap();
    std::env::set_var("PS3UPLOAD_REPORT_DIR", dir.path());
    let ps3 = ps3upload_fake::FakePs3::start(&dir.path().join("ps3")).await.unwrap();
    log::open(dir.path());
    log::note("Bob's PS3 at 192.168.7.7 said: no\nsecond line");
    let consoles = Arc::new(store::Consoles::open(dir.path()));
    let console = |id: &str, host: &str, ftp_port| store::Console {
        id: id.into(),
        name: "Bob's PS3".into(),
        host: host.into(),
        ftp_port,
        http_port: ps3.http.port(),
        password: Some("hunter22".into()),
        helper_port: 0,
        loader_port: 0,
    };
    consoles.change(|l| l.push(console("a", "127.0.0.1", ps3.ftp.port()))).unwrap();
    let queue = Queue::open(dir.path(), consoles.clone());
    let text = report::text(&consoles, &queue).await;
    for part in [
        "webMAN files",
        "open: 220 webMAN",
        "loader (0): not used",
        "PS3 1 at [address] said: no second line",
    ] {
        assert!(text.contains(part), "{part} is not in: {text}");
    }
    for part in ["Bob", "hunter22", "192.168"] {
        assert!(!text.contains(part), "{part} is in: {text}");
    }
    let path = report::save(&text).unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
    assert!(path.extension().is_some_and(|e| e == "txt"));
}
