//! Whole transfers against the stand-in PS3, with the things that go wrong.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering::SeqCst;
use std::sync::Arc;
use std::time::Duration;

use ps3upload_engine::jobs::{Existing, Kind, Options, Queue, Status, View};
use ps3upload_engine::store::{Console, Consoles};
use ps3upload_fake::FakePs3;
use tokio::task::JoinHandle;

struct Rig {
    dir: tempfile::TempDir,
    ps3: FakePs3,
    queue: Arc<Queue>,
    runner: JoinHandle<()>,
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.runner.abort();
    }
}

fn bytes(len: usize) -> Vec<u8> {
    let mut x = 0x2545_f491u32;
    let mut next = || {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        x as u8
    };
    (0..len).map(|_| next()).collect()
}

impl Rig {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let ps3 = FakePs3::start(&dir.path().join("ps3")).await.unwrap();
        let consoles = Arc::new(Consoles::open(&dir.path().join("state")));
        let console = Console {
            id: "c".into(),
            name: "PS3".into(),
            host: "127.0.0.1".into(),
            ftp_port: ps3.ftp.port(),
            http_port: ps3.http.port(),
            password: None,
            helper_port: 0,
            loader_port: 0,
        };
        consoles.change(|list| list.push(console)).unwrap();
        let queue = Queue::open(&dir.path().join("state"), consoles);
        let runner = tokio::spawn(queue.clone().run());
        Self { dir, ps3, queue, runner }
    }

    /// The app closed and opened again.
    async fn restart(&mut self) {
        self.runner.abort();
        let _ = (&mut self.runner).await;
        let state = self.dir.path().join("state");
        self.queue = Queue::open(&state, Arc::new(Consoles::open(&state)));
        self.runner = tokio::spawn(self.queue.clone().run());
    }

    fn file(&self, name: &str, content: &[u8]) -> PathBuf {
        let path = self.dir.path().join("src").join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, content).unwrap();
        path
    }

    fn upload(&self, from: &Path, to: &str, options: Options) -> String {
        let from = from.to_str().unwrap().into();
        self.queue.add(Kind::Upload, "c".into(), from, to.into(), options).id
    }

    async fn until(&self, id: &str, what: impl Fn(&View) -> bool) -> View {
        for _ in 0..3000 {
            let view = self.queue.get(id).unwrap().view();
            if what(&view) {
                return view;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("still {:?}", self.queue.get(id).unwrap().view());
    }

    async fn over(&self, id: &str) -> View {
        self.until(id, |v| v.status.is_over()).await
    }

    fn on_ps3(&self, path: &str) -> Vec<u8> {
        std::fs::read(self.ps3.local(path)).unwrap()
    }

    /// Temporary files left in a folder of the PS3.
    fn temporary(&self, dir: &str) -> Vec<String> {
        let names = std::fs::read_dir(self.ps3.local(dir)).unwrap().flatten();
        names
            .map(|e| e.file_name().into_string().unwrap())
            .filter(|n| n.contains(".ps3up"))
            .collect()
    }
}

const PKG: &str = "/dev_hdd0/packages/a b.pkg";
const DIR: &str = "/dev_hdd0/packages";

#[tokio::test]
async fn uploads_a_folder() {
    let rig = Rig::new().await;
    let big = bytes(3_000_000);
    rig.file("game/USRDIR/EBOOT.BIN", &big);
    rig.file("game/PARAM.SFO", b"sfo");
    rig.file("game/empty.txt", b"");
    std::fs::create_dir_all(rig.dir.path().join("src/game/none")).unwrap();
    let from = rig.dir.path().join("src/game");
    let options = Options { verify: true, ..Options::default() };
    let id = rig.upload(&from, "/dev_hdd0/game/TEST00001", options);
    let view = rig.over(&id).await;
    assert_eq!((view.status, view.message), (Status::Done, None));
    assert_eq!((view.files_done, view.bytes_done), (3, 3_000_003));
    assert_eq!(rig.on_ps3("/dev_hdd0/game/TEST00001/USRDIR/EBOOT.BIN"), big);
    assert_eq!(rig.on_ps3("/dev_hdd0/game/TEST00001/empty.txt"), b"");
    assert!(rig.ps3.local("/dev_hdd0/game/TEST00001/none").is_dir());
    assert!(rig.temporary("/dev_hdd0/game/TEST00001").is_empty());

    // Again, leaving what is the same.
    rig.file("game/PARAM.SFO", b"longer");
    let options = Options { existing: Existing::SkipSameSize, ..Options::default() };
    let id = rig.upload(&from, "/dev_hdd0/game/TEST00001", options);
    let view = rig.over(&id).await;
    assert_eq!((view.status, view.skipped), (Status::Done, 2));
    assert_eq!(rig.on_ps3("/dev_hdd0/game/TEST00001/PARAM.SFO"), b"longer");
}

#[tokio::test]
async fn installs_after_the_upload() {
    let rig = Rig::new().await;
    let from = rig.file("a b.pkg", b"pkg");
    let options = Options { install: true, ..Options::default() };
    let id = rig.upload(&from, PKG, options);
    assert_eq!(rig.over(&id).await.status, Status::Done);
    assert!(rig.ps3.log().contains(&format!("/install_ps3{PKG}")));
}

#[tokio::test]
async fn pauses_and_goes_on_where_it_was() {
    let mut rig = Rig::new().await;
    let data = bytes(8_000_000);
    let from = rig.file("a", &data);
    std::fs::write(rig.ps3.local(PKG), b"the old one").unwrap();
    rig.ps3.state.faults.upload_delay_ms.store(5, SeqCst);
    let id = rig.upload(&from, PKG, Options::default());
    rig.until(&id, |v| v.bytes_done > 2_000_000).await;
    rig.queue.pause(&id).unwrap();
    rig.until(&id, |v| v.status == Status::Paused).await;
    assert!(rig.queue.get(&id).unwrap().view().bytes_done > 2_000_000);
    // The old file is untouched until the new one is complete.
    assert_eq!(rig.on_ps3(PKG), b"the old one");
    rig.restart().await;
    rig.ps3.state.faults.upload_delay_ms.store(0, SeqCst);
    rig.queue.resume(&id).unwrap();
    assert_eq!(rig.over(&id).await.status, Status::Done);
    assert_eq!(rig.on_ps3(PKG), data);
    assert!(rig.temporary(DIR).is_empty());
    let resumed =
        rig.ps3.log().iter().any(|l| {
            l.strip_prefix("REST ").is_some_and(|n| n.parse::<u64>().unwrap() >= 2_000_000)
        });
    assert!(resumed, "{:?}", rig.ps3.log());
}

#[tokio::test]
async fn survives_a_late_delete() {
    late_delete(true).await;
}

#[tokio::test]
async fn survives_a_late_delete_without_renaming() {
    late_delete(false).await;
}

/// The dangerous one: the PS3 deletes the broken file by name while the app has gone on with it.
async fn late_delete(rename_works: bool) {
    let rig = Rig::new().await;
    let faults = &rig.ps3.state.faults;
    faults.no_rename.store(!rename_works, SeqCst);
    faults.late_delete_ms.store(2300, SeqCst);
    faults.upload_delay_ms.store(5, SeqCst);
    faults.cut_upload_after.store(2_000_000, SeqCst);
    let data = bytes(6_000_000);
    let from = rig.file("a", &data);
    let id = rig.upload(&from, PKG, Options::default());
    if !rename_works {
        // Only the new unfinished files: the last step must still get its real name.
        tokio::time::sleep(Duration::from_millis(2300)).await;
        faults.no_rename.store(false, SeqCst);
    }
    let view = rig.over(&id).await;
    assert_eq!((view.status, view.message), (Status::Done, None));
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!(rig.on_ps3(PKG), data);
    assert!(rig.temporary(DIR).is_empty());
    let log = rig.ps3.log();
    let resumed = log.windows(2).any(|w| w[0].starts_with("REST ") && w[1].starts_with("STOR "));
    assert_eq!(resumed, rename_works);
}

#[tokio::test]
async fn starts_over_when_the_ps3_deleted_it() {
    let rig = Rig::new().await;
    rig.ps3.state.faults.cut_upload_after.store(1_000_000, SeqCst);
    let data = bytes(3_000_000);
    let from = rig.file("a", &data);
    let id = rig.upload(&from, PKG, Options::default());
    assert_eq!(rig.over(&id).await.status, Status::Done);
    assert_eq!(rig.on_ps3(PKG), data);
}

#[tokio::test]
async fn notices_a_cut_off_file() {
    let rig = Rig::new().await;
    rig.ps3.state.faults.short_write.store(true, SeqCst);
    std::fs::write(rig.ps3.local(PKG), b"the old one").unwrap();
    let from = rig.file("a", &bytes(1000));
    let id = rig.upload(&from, PKG, Options::default());
    let view = rig.over(&id).await;
    assert_eq!(view.status, Status::Failed);
    assert_eq!(rig.on_ps3(PKG), b"the old one");
}

#[tokio::test]
async fn refuses_before_it_starts() {
    let rig = Rig::new().await;
    let from = rig.file("a", b"x");
    for (to, why) in [
        ("/dev_flash/vsh/a", "needs it"),
        ("/dev_usb001/a", "not connected"),
        ("/dev_hdd0/mms/a", "needs it"),
    ] {
        let id = rig.upload(&from, to, Options::default());
        let view = rig.over(&id).await;
        assert_eq!(view.status, Status::Failed);
        assert!(view.message.as_ref().unwrap().contains(why), "{view:?}");
    }
    let big = rig.file("big", b"");
    std::fs::File::options().write(true).open(&big).unwrap().set_len(5_000_000_000).unwrap();
    let id = rig.upload(&big, "/dev_usb000/big", Options::default());
    assert!(rig.over(&id).await.message.unwrap().contains("4 GB"));
    assert!(!rig.ps3.log().iter().any(|l| l.starts_with("STOR")));
}

#[tokio::test]
async fn cancel_removes_the_unfinished_file() {
    let rig = Rig::new().await;
    rig.ps3.state.faults.upload_delay_ms.store(5, SeqCst);
    let from = rig.file("a", &bytes(8_000_000));
    let id = rig.upload(&from, PKG, Options::default());
    rig.until(&id, |v| v.bytes_done > 1_000_000).await;
    assert!(rig.queue.remove(&id).is_err());
    rig.queue.pause(&id).unwrap();
    rig.until(&id, |v| v.status == Status::Paused).await;
    assert_eq!(rig.temporary(DIR).len(), 1);
    rig.queue.cancel(&id).unwrap();
    rig.until(&id, |v| v.status == Status::Cancelled).await;
    assert!(rig.temporary(DIR).is_empty());
    rig.queue.remove(&id).unwrap();
    assert!(rig.queue.views().is_empty());
}

#[tokio::test]
async fn downloads_a_folder() {
    let rig = Rig::new().await;
    let data = bytes(2_000_000);
    let save = "/dev_hdd0/home/00000001/savedata/SAVE1";
    std::fs::create_dir_all(rig.ps3.local(save).join("sub")).unwrap();
    std::fs::write(rig.ps3.local(save).join("sub/DATA"), &data).unwrap();
    std::fs::write(rig.ps3.local(save).join("PARAM.SFO"), b"sfo").unwrap();
    let to = rig.dir.path().join("out/SAVE1");
    // An unfinished one that belongs to nothing: its content must not end up in the file.
    std::fs::create_dir_all(to.join("sub")).unwrap();
    std::fs::write(to.join("sub/DATA.ps3part"), b"rubbish").unwrap();
    let to_text = to.to_str().unwrap().to_string();
    let id = rig.queue.add(Kind::Download, "c".into(), save.into(), to_text, Options::default()).id;
    let view = rig.over(&id).await;
    assert_eq!((view.status, view.message), (Status::Done, None));
    assert_eq!(std::fs::read(to.join("sub/DATA")).unwrap(), data);
    assert_eq!(std::fs::read(to.join("PARAM.SFO")).unwrap(), b"sfo");
}

/// Finished files that were deleted or changed since are sent again.
#[tokio::test]
async fn looks_again_when_it_goes_on() {
    let mut rig = Rig::new().await;
    for name in ["a", "b", "c"] {
        rig.file(&format!("set/{name}"), name.as_bytes());
    }
    let last = bytes(8_000_000);
    rig.file("set/z", &last);
    rig.ps3.state.faults.upload_delay_ms.store(5, SeqCst);
    let id = rig.upload(&rig.dir.path().join("src/set"), "/dev_hdd0/set", Options::default());
    rig.until(&id, |v| v.files_done == 3 && v.bytes_done > 1_000_000).await;
    rig.queue.pause(&id).unwrap();
    rig.until(&id, |v| v.status == Status::Paused).await;
    std::fs::remove_file(rig.ps3.local("/dev_hdd0/set/a")).unwrap();
    std::fs::write(rig.ps3.local("/dev_hdd0/set/b"), b"longer").unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;
    rig.file("set/c", b"C"); // the same size
    rig.restart().await;
    rig.ps3.state.faults.upload_delay_ms.store(0, SeqCst);
    rig.queue.resume(&id).unwrap();
    let view = rig.over(&id).await;
    assert_eq!((view.status, view.files_done), (Status::Done, 4));
    for (name, content) in [("a", b"a".as_slice()), ("b", b"b"), ("c", b"C"), ("z", &last)] {
        assert_eq!(rig.on_ps3(&format!("/dev_hdd0/set/{name}")), content, "{name}");
    }
    assert!(rig.temporary("/dev_hdd0/set").is_empty());
}

#[tokio::test]
async fn a_refused_install_does_not_send_again() {
    let rig = Rig::new().await;
    rig.ps3.state.faults.in_game.store(true, SeqCst);
    let from = rig.file("a b.pkg", b"pkg");
    let id = rig.upload(&from, PKG, Options { install: true, ..Options::default() });
    let view = rig.over(&id).await;
    assert_eq!(view.status, Status::Failed);
    assert!(view.message.unwrap().contains("XMB"));
    rig.ps3.state.faults.in_game.store(false, SeqCst);
    rig.queue.resume(&id).unwrap();
    assert_eq!(rig.over(&id).await.status, Status::Done);
    assert_eq!(rig.ps3.log().iter().filter(|l| l.starts_with("STOR")).count(), 1);
}

/// Closed at any moment, again and again, with the connection breaking in between.
#[tokio::test]
async fn survives_being_closed_at_any_moment() {
    let mut rig = Rig::new().await;
    let mut files = vec![];
    for (i, len) in [0, 1, 70_000, 900_000, 2_500_000, 40, 3_000_000].into_iter().enumerate() {
        files.push((format!("f{i}"), bytes(len)));
        rig.file(&format!("set/f{i}"), &files[i].1);
    }
    let faults = &rig.ps3.state.clone().faults;
    faults.upload_delay_ms.store(2, SeqCst);
    faults.late_delete_ms.store(150, SeqCst);
    let id = rig.upload(&rig.dir.path().join("src/set"), "/dev_hdd0/set", Options::default());
    for (round, wait) in bytes(60).into_iter().enumerate() {
        tokio::time::sleep(Duration::from_millis(u64::from(wait) / 2)).await;
        if round % 7 == 3 {
            faults.cut_upload_after.store(i64::from(wait) * 5000, SeqCst);
        }
        rig.restart().await;
        let _ = rig.queue.resume(&id);
    }
    faults.cut_upload_after.store(-1, SeqCst);
    let view = rig.over(&id).await;
    assert_eq!((view.status, view.message), (Status::Done, None));
    tokio::time::sleep(Duration::from_millis(400)).await;
    for (name, content) in &files {
        assert!(rig.on_ps3(&format!("/dev_hdd0/set/{name}")) == *content, "{name}");
    }
    assert_eq!(rig.temporary("/dev_hdd0/set"), Vec::<String>::new());
}
