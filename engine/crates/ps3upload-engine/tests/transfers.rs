//! Whole transfers against the stand-in PS3, with the things that go wrong.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering::SeqCst;
use std::sync::Arc;
use std::time::Duration;

use ps3upload_engine::jobs::{Existing, Kind, Options, Queue, Restore, Status, View};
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

    async fn close(&mut self) {
        self.runner.abort();
        let _ = std::mem::replace(&mut self.runner, tokio::spawn(async {})).await;
    }

    /// The app closed and opened again.
    async fn restart(&mut self) {
        self.close().await;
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
    faults.late_delete_in_next.store(true, SeqCst);
    faults.cut_upload_after.store(2_000_000, SeqCst);
    let data = bytes(6_000_000);
    let from = rig.file("a", &data);
    let id = rig.upload(&from, PKG, Options::default());
    let view = rig.over(&id).await;
    assert_eq!((view.status, view.message), (Status::Done, None));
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
    // What arrived wrong makes room at once.
    assert!(rig.temporary(DIR).is_empty());
    rig.queue.cancel(&id).unwrap();
    rig.until(&id, |v| v.status == Status::Cancelled).await;
    assert!(rig.temporary(DIR).is_empty());
    rig.queue.remove(&id).unwrap();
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

/// Cancel is the last word, whatever is pressed after it.
#[tokio::test]
async fn cancelled_is_cancelled() {
    let rig = Rig::new().await;
    rig.ps3.state.faults.upload_delay_ms.store(5, SeqCst);
    let from = rig.file("a", &bytes(8_000_000));
    let id = rig.upload(&from, PKG, Options::default());
    rig.until(&id, |v| v.bytes_done > 1_000_000).await;
    rig.queue.cancel(&id).unwrap();
    let _ = rig.queue.pause(&id);
    assert_eq!(rig.over(&id).await.status, Status::Cancelled);
    assert!(rig.temporary(DIR).is_empty());
}

/// Also when PS3Upload is closed before the PS3 was cleaned up.
#[tokio::test]
async fn cancelled_stays_cancelled_after_a_restart() {
    let mut rig = Rig::new().await;
    rig.ps3.state.faults.upload_delay_ms.store(5, SeqCst);
    let from = rig.file("a", &bytes(8_000_000));
    let id = rig.upload(&from, PKG, Options::default());
    rig.until(&id, |v| v.bytes_done > 1_000_000).await;
    rig.queue.pause(&id).unwrap();
    rig.until(&id, |v| v.status == Status::Paused).await;
    assert_eq!(rig.temporary(DIR).len(), 1);
    rig.close().await; // nobody is there to clean up
    assert_eq!(rig.queue.cancel(&id).unwrap().status, Status::Queued);
    assert!(rig.queue.pause(&id).is_err() && rig.queue.resume(&id).is_err());
    rig.restart().await;
    rig.until(&id, |v| v.status == Status::Cancelled).await;
    assert!(rig.temporary(DIR).is_empty());
}

/// Closed while it waited: that is not a pause that somebody chose.
#[tokio::test]
async fn knows_what_only_waits_because_it_was_closed() {
    let mut rig = Rig::new().await;
    rig.ps3.state.faults.upload_delay_ms.store(5, SeqCst);
    let from = rig.file("a", &bytes(8_000_000));
    let ids: Vec<_> = ["a", "b", "c"]
        .map(|n| format!("{DIR}/{n}"))
        .map(|to| rig.upload(&from, &to, Options::default()))
        .into();
    rig.queue.pause(&ids[2]).unwrap();
    rig.until(&ids[0], |v| v.bytes_done > 1_000_000).await;
    rig.restart().await;
    assert_eq!([0, 1, 2].map(|n| rig.queue.was_closed(&ids[n])), [true, true, false]);
    rig.queue.resume(&ids[1]).unwrap();
    assert!(!rig.queue.was_closed(&ids[1]));
}

/// The connection broke a second time, just before the unfinished file got its new name on the PS3: it is still there
/// under the old one, and a full drive has no room for another.
#[tokio::test]
async fn finds_the_file_under_its_old_name() {
    let mut rig = Rig::new().await;
    rig.ps3.state.faults.upload_delay_ms.store(5, SeqCst);
    let data = bytes(8_000_000);
    let from = rig.file("a", &data);
    let id = rig.upload(&from, PKG, Options::default());
    rig.until(&id, |v| v.bytes_done > 3_000_000).await;
    rig.queue.pause(&id).unwrap();
    rig.until(&id, |v| v.status == Status::Paused).await;
    rig.close().await;
    let job = rig.dir.path().join(format!("state/transfers/{id}.json"));
    let mut saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&job).unwrap()).unwrap();
    let old = saved["part"]["path"].as_str().unwrap().to_string();
    saved["part"]["path"] = format!("{}-9", old.rsplit_once('-').unwrap().0).into();
    saved["leftovers"] = serde_json::json!([old]);
    std::fs::write(&job, serde_json::to_vec(&saved).unwrap()).unwrap();
    let before = rig.ps3.log().len();
    rig.restart().await;
    rig.queue.resume(&id).unwrap();
    assert_eq!(rig.over(&id).await.status, Status::Done);
    assert_eq!(rig.on_ps3(PKG), data);
    assert!(rig.temporary(DIR).is_empty());
    let rest = |l: &String| l.strip_prefix("REST ").and_then(|n| n.parse::<u64>().ok());
    assert!(rig.ps3.log()[before..].iter().filter_map(rest).any(|n| n > 1_000_000), "it went on");
}

/// A crash between the two files of a transfer: its list can be shorter than what it had done.
#[tokio::test]
async fn a_list_that_is_too_short() {
    let mut rig = Rig::new().await;
    rig.ps3.state.faults.upload_delay_ms.store(5, SeqCst);
    for n in 0..4 {
        rig.file(&format!("many/{n}"), &bytes(1_500_000));
    }
    let many = rig.dir.path().join("src/many");
    let id = rig.upload(&many, "/dev_hdd0/packages/many", Options::default());
    rig.until(&id, |v| v.files_done >= 2).await;
    rig.queue.pause(&id).unwrap();
    rig.until(&id, |v| v.status == Status::Paused).await;
    let list = rig.dir.path().join("state/transfers").join(format!("{id}.files"));
    let mut plan: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&list).unwrap()).unwrap();
    plan["files"].as_array_mut().unwrap().truncate(1);
    std::fs::write(&list, plan.to_string()).unwrap();
    rig.restart().await;
    rig.ps3.state.faults.upload_delay_ms.store(0, SeqCst);
    rig.queue.resume(&id).unwrap();
    let other = rig.upload(&rig.file("b", b"b"), "/dev_hdd0/packages/b", Options::default());
    assert_eq!(rig.over(&id).await.status, Status::Done);
    assert_eq!(rig.over(&other).await.status, Status::Done);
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
    let work = rig.dir.path().join("out/SAVE1.ps3part");
    std::fs::create_dir_all(work.join("sub")).unwrap();
    std::fs::write(work.join("sub/DATA.ps3part"), b"rubbish").unwrap();
    let to_text = to.to_str().unwrap().to_string();
    let id = rig.queue.add(Kind::Download, "c".into(), save.into(), to_text, Options::default()).id;
    let view = rig.over(&id).await;
    assert_eq!((view.status, view.message), (Status::Done, None));
    assert_eq!(std::fs::read(to.join("sub/DATA")).unwrap(), data);
    assert_eq!(std::fs::read(to.join("PARAM.SFO")).unwrap(), b"sfo");
    assert!(!work.exists());
}

/// The game saved again while its backup was paused: nothing of the old save is left in it.
#[tokio::test]
async fn a_backup_is_of_one_moment() {
    let mut rig = Rig::new().await;
    let save = rig.ps3.local("/dev_hdd0/home/00000001/savedata/SAVE1");
    std::fs::create_dir_all(&save).unwrap();
    let put = |name: &str, content: &[u8], day: u64| {
        std::fs::write(save.join(name), content).unwrap();
        let when = std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000 + day * 86400);
        let file = std::fs::File::options().write(true).open(save.join(name)).unwrap();
        file.set_modified(when).unwrap();
    };
    let (old, new) = (bytes(60_000_000), bytes(60_000_000).into_iter().rev().collect::<Vec<_>>());
    put("a", b"old", 0);
    put("b", b"same", 0);
    put("c", b"gone soon", 0);
    put("z", &old, 0);
    let to = rig.dir.path().join("SAVE1");
    let from = "/dev_hdd0/home/00000001/savedata/SAVE1".to_string();
    let dest = to.to_str().unwrap().to_string();
    let id = rig.queue.add(Kind::Download, "c".into(), from, dest, Options::default()).id;
    rig.until(&id, |v| v.files_done == 3 && v.bytes_done > 100_000).await;
    rig.queue.pause(&id).unwrap();
    rig.until(&id, |v| v.status == Status::Paused).await;
    assert!(!to.exists(), "it has its own name only when it is complete");
    put("a", b"new", 1);
    put("d", b"added", 1);
    put("z", &new, 1);
    std::fs::remove_file(save.join("c")).unwrap();
    rig.restart().await;
    rig.queue.resume(&id).unwrap();
    let view = rig.over(&id).await;
    assert_eq!((view.status, view.message, view.files_done), (Status::Done, None, 4));
    let mut names: Vec<_> =
        std::fs::read_dir(&to).unwrap().map(|e| e.unwrap().file_name()).collect();
    names.sort();
    assert_eq!(names, ["a", "b", "d", "z"]);
    for (name, content) in [("a", b"new".as_slice()), ("b", b"same"), ("d", b"added"), ("z", &new)]
    {
        assert!(std::fs::read(to.join(name)).unwrap() == content, "{name}");
    }

    // Cancelled half way: what arrived stays, and its name says that it is not everything.
    let to = rig.dir.path().join("SAVE2");
    let from = "/dev_hdd0/home/00000001/savedata/SAVE1".to_string();
    let dest = to.to_str().unwrap().to_string();
    let id = rig.queue.add(Kind::Download, "c".into(), from, dest, Options::default()).id;
    rig.until(&id, |v| v.files_done == 3).await;
    rig.queue.cancel(&id).unwrap();
    let view = rig.over(&id).await;
    assert_eq!(view.status, Status::Cancelled);
    assert!(view.message.unwrap().contains("SAVE2.ps3part"));
    assert!(!to.exists() && rig.dir.path().join("SAVE2.ps3part/a").exists());
}

/// A backup takes the place of the save when all of it has arrived, not before.
#[tokio::test]
async fn a_save_stays_until_the_backup_is_there() {
    let rig = Rig::new().await;
    let home = "/dev_hdd0/home/00000001/savedata";
    std::fs::create_dir_all(rig.ps3.local(home).join("SAVE1")).unwrap();
    std::fs::write(rig.ps3.local(home).join("SAVE1/DATA"), b"now").unwrap();
    rig.file("backup/DATA", &bytes(8_000_000));
    let start = || {
        let source = rig.dir.path().join("src/backup").to_str().unwrap().to_string();
        let restore = Restore { user: "00000001".into(), name: "SAVE1".into(), aside: None };
        let dest = |_: &[String]| format!("{home}/SAVE1");
        let options = Options::default();
        rig.queue.add_as(Kind::Upload, "c".into(), source, options, Some(restore), dest).id
    };
    rig.ps3.state.faults.upload_delay_ms.store(5, SeqCst);
    let id = start();
    rig.until(&id, |v| v.bytes_done > 1_000_000).await;
    assert_eq!(rig.on_ps3(&format!("{home}/SAVE1/DATA")), b"now");
    rig.queue.cancel(&id).unwrap();
    assert_eq!(rig.over(&id).await.status, Status::Cancelled);
    assert_eq!(rig.on_ps3(&format!("{home}/SAVE1/DATA")), b"now");
    let left = std::fs::read_dir(rig.ps3.local("/dev_hdd0/tmp/ps3upload/restore")).unwrap();
    assert_eq!(left.count(), 0);

    rig.ps3.state.faults.upload_delay_ms.store(0, SeqCst);
    let view = rig.over(&start()).await;
    assert_eq!(view.status, Status::Done, "{view:?}");
    assert_eq!(rig.on_ps3(&format!("{home}/SAVE1/DATA")), bytes(8_000_000));
    let kept = view.message.unwrap();
    assert_eq!(rig.on_ps3(&format!("{}/DATA", kept.rsplit(' ').next().unwrap())), b"now");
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

/// A package was being unpacked by our helper, and now only webMAN answers: that is not the end of the install.
#[tokio::test]
async fn an_install_waits_for_our_helper() {
    use ps3upload_core::pkg::Cipher;
    use ps3upload_engine::install::{PackagePlan, Route};
    use ps3upload_engine::walk::{Plan, PlanFile};
    let rig = Rig::new().await;
    let from = rig.file("Game.pkg", &bytes(1000));
    let id = rig.upload(&from, PKG, Options { install: true, ..Options::default() });
    let route = Route::New { from: "/dev_hdd0/tmp/ps3upload/install/X".into(), to: "/x".into() };
    let package = PackagePlan {
        cipher: Cipher { debug: true, seed: [0; 16] },
        data_at: 0,
        content_id: "X".into(),
        content_type: 5,
        title: "X".into(),
        sfo: None,
        icon: None,
        route,
        folder: false,
        keeps_game: false,
    };
    let file = PlanFile { rel: "a".into(), size: 5, inside: Some(0), ..PlanFile::default() };
    let plan = Plan { files: vec![file], package: Some(package), ..Plan::default() };
    rig.queue.get(&id).unwrap().set_plan(plan);
    let waits = |v: &View| v.message.as_ref().is_some_and(|m| m.contains("Open PS3Upload there"));
    let view = rig.until(&id, waits).await;
    assert_eq!(view.status, Status::Running, "{view:?}");
    assert!(!rig.ps3.log().iter().any(|l| l.starts_with("STOR")));
    rig.queue.cancel(&id).unwrap();
    assert_eq!(rig.over(&id).await.status, Status::Cancelled);
}

#[tokio::test(flavor = "multi_thread")]
async fn remembers_how_fast_the_ps3_is() {
    let mut rig = Rig::new().await;
    let small = rig.file("small.bin", &bytes(100_000));
    let id = rig.upload(&small, "/dev_hdd0/small.bin", Options::default());
    assert_eq!(rig.over(&id).await.status, Status::Done);
    assert_eq!(rig.queue.speed("c"), None);

    let large = rig.file("large.bin", &bytes(24_000_000));
    let id = rig.upload(&large, "/dev_hdd0/large.bin", Options::default());
    assert_eq!(rig.over(&id).await.status, Status::Done);
    let speed = rig.queue.speed("c");
    assert!(speed.is_some_and(|s| s > 0));
    rig.restart().await;
    assert_eq!(rig.queue.speed("c"), speed);
}

#[tokio::test(flavor = "multi_thread")]
async fn says_how_much_waits() {
    let rig = Rig::new().await;
    let first = rig.file("first.bin", &bytes(3_000_000));
    rig.ps3.state.faults.upload_delay_ms.store(20, SeqCst);
    let first = rig.upload(&first, "/dev_hdd0/first.bin", Options::default());
    rig.file("folder/a", &bytes(700));
    let folder = rig.file("folder/deep/b", &bytes(300));
    let folder = folder.parent().unwrap().parent().unwrap().to_path_buf();
    let second = rig.upload(&folder, "/dev_hdd0/folder", Options::default());
    let waits = rig.until(&second, |j| j.bytes_total > 0).await;
    assert_eq!((waits.status, waits.bytes_total, waits.files_total), (Status::Queued, 1000, 0));
    assert_eq!(rig.over(&first).await.status, Status::Done);
    assert_eq!(rig.over(&second).await.bytes_done, 1000);
}

#[tokio::test]
async fn one_that_is_wanted_goes_first() {
    let rig = Rig::new().await;
    rig.runner.abort();
    let ids: Vec<_> = ["a", "b", "c", "d"]
        .map(|n| rig.upload(&rig.file(n, b"x"), &format!("{DIR}/{n}"), Options::default()))
        .into();
    assert!(rig.queue.first("nothing").is_err());
    rig.queue.first(&ids[2]).unwrap();
    rig.queue.first(&ids[3]).unwrap();
    let runner = tokio::spawn(rig.queue.clone().run());
    let mut ends = Vec::new();
    for id in &ids {
        ends.push((rig.over(id).await.finished.unwrap(), id.clone()));
    }
    assert!(rig.queue.first(&ids[0]).is_err(), "it is over");
    runner.abort();
    // Several can end within the same moment, but none before one that goes first.
    let end = |n: usize| ends.iter().find(|(_, id)| *id == ids[n]).unwrap().0;
    assert!(end(3) <= end(2) && end(2) <= end(0) && end(0) <= end(1), "{ends:?}");
}
