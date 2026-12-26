//! The client against the stand-in PS3.

use std::sync::atomic::Ordering::SeqCst;

use ps3upload_core::ftp::{Ftp, FtpError};
use ps3upload_core::webman::{Power, WebError, WebMan};
use ps3upload_core::{discover, ftp};
use ps3upload_fake::FakePs3;

async fn ps3() -> (tempfile::TempDir, FakePs3) {
    let dir = tempfile::tempdir().unwrap();
    let ps3 = FakePs3::start(dir.path()).await.unwrap();
    (dir, ps3)
}

async fn put(ftp: &mut Ftp, path: &str, at: u64, bytes: &[u8]) -> ftp::Result<()> {
    let mut up = ftp.store(path, at).await?;
    up.write(bytes).await?;
    up.finish().await.map(|_| ())
}

#[tokio::test]
async fn files() {
    let (_dir, ps3) = ps3().await;
    let mut ftp = Ftp::connect(ps3.ftp, None).await.unwrap();
    let path = "/dev_hdd0/packages/a name.bin";
    put(&mut ftp, path, 0, b"hello ").await.unwrap();
    // Goes on where it stopped.
    put(&mut ftp, path, 6, b"world").await.unwrap();
    assert_eq!(std::fs::read(ps3.local(path)).unwrap(), b"hello world");
    assert_eq!(ftp.size(path).await.unwrap(), Some(11));
    assert_eq!(ftp.size("/dev_hdd0/none").await.unwrap(), None);

    let mut down = ftp.retrieve(path, 6).await.unwrap();
    let (mut got, mut buf) = (Vec::new(), [0u8; 4]);
    loop {
        let n = down.read(&mut buf).await.unwrap();
        if n == 0 {
            break;
        }
        got.extend_from_slice(&buf[..n]);
    }
    down.finish().await.unwrap();
    assert_eq!(got, b"world");

    ftp.make_dir("/dev_hdd0/game/X").await.unwrap();
    ftp.make_dir("/dev_hdd0/game/X").await.unwrap();
    ftp.rename(path, "/dev_hdd0/game/X/b.bin").await.unwrap();
    let list = ftp.list("/dev_hdd0/game/X").await.unwrap().unwrap();
    assert_eq!(list.entries.len(), 1);
    assert_eq!((list.entries[0].name.as_str(), list.entries[0].size), ("b.bin", 11));
    assert!(ftp.list("/dev_hdd0/missing").await.unwrap().is_none());
    ftp.delete_dir("/dev_hdd0/game/X").await.unwrap();
    assert!(!ftp.is_dir("/dev_hdd0/game/X").await.unwrap());
}

#[tokio::test]
async fn says_the_drive_is_full() {
    let (_dir, ps3) = ps3().await;
    ps3.state.faults.full.store(true, SeqCst);
    let mut ftp = Ftp::connect(ps3.ftp, None).await.unwrap();
    let mut up = ftp.store("/dev_hdd0/x", 0).await.unwrap();
    let block = vec![0u8; 1 << 20];
    let error = loop {
        if let Err(e) = up.write(&block).await {
            break up.failure(e).await;
        }
    };
    assert!(error.to_string().contains("full"), "{error}");
}

#[tokio::test]
async fn password() {
    let dir = tempfile::tempdir().unwrap();
    let ps3 = FakePs3::start_on(dir.path(), 0, 0, Some("secret".into())).await.unwrap();
    assert!(matches!(Ftp::connect(ps3.ftp, None).await, Err(FtpError::Login)));
    assert!(Ftp::connect(ps3.ftp, Some("secret")).await.is_ok());
}

#[tokio::test]
async fn web_commands() {
    let (_dir, ps3) = ps3().await;
    let web = WebMan::new(ps3.http);
    assert_eq!(web.sensors().await.unwrap().cpu_c, Some(61));
    std::fs::write(ps3.local("/dev_hdd0/packages/My App.pkg"), b"x").unwrap();
    web.install("/dev_hdd0/packages/My App.pkg").await.unwrap();
    assert!(web.install("/dev_hdd0/packages/no.pkg").await.is_err());
    assert!(web.install("/dev_hdd0/packages/a?restart.ps3").await.is_err());
    ps3.state.faults.in_game.store(true, SeqCst);
    match web.install("/dev_hdd0/packages/My App.pkg").await {
        Err(WebError::Refused(why)) => assert!(why.contains("XMB")),
        other => panic!("{other:?}"),
    }
    web.power(Power::Restart).await.unwrap();
    assert_eq!(ps3.log().last().unwrap(), "/restart.ps3");
}

#[tokio::test]
async fn finds_it() {
    let (_dir, ps3) = ps3().await;
    let found = discover::scan_hosts([ps3.ftp.ip()], [1, 1, ps3.ftp.port()]).await;
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].what, "webMAN 1.47.50h MOD");
}
