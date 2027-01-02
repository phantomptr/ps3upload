//! The transfer queue. One transfer runs at a time, in order; each is a file of its own on disk,
//! so a restart loses nothing. How a file is sent is in `transfer.rs`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use ps3upload_core::paths;
use serde::{Deserialize, Serialize};
use tokio::sync::{watch, Notify};

use crate::store::{self, Consoles};
use crate::transfer;
use crate::unpack::Unpacks;
use crate::walk::Plan;
use crate::{inbox, library, log, walk};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Upload,
    Download,
    /// From the PS3 to the PS3: another drive or folder.
    Copy,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Queued,
    Running,
    Paused,
    Done,
    Failed,
    Cancelled,
}

impl Status {
    pub fn is_over(self) -> bool {
        matches!(self, Status::Done | Status::Failed | Status::Cancelled)
    }
}

/// What to do with a file that is on the PS3 already.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Existing {
    #[default]
    Replace,
    /// Leave it when it has the same size.
    SkipSameSize,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Options {
    pub existing: Existing,
    /// Read every file back from the PS3 and compare it.
    pub verify: bool,
    /// Start installing the package once it is there (one `.pkg` file).
    pub install: bool,
    /// A disc image goes in parts, `.iso.0`, `.iso.1`..., which the PS3 takes as one: FAT32 has no file over 4 GB.
    pub split: bool,
    /// A copy on the PS3: what was copied goes away once all of it is there.
    pub moves: bool,
}

/// The unfinished file on the other side.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Part {
    pub file: usize,
    pub path: String,
    /// The connection broke while this was being written: the PS3 may still delete it by name.
    pub broken: bool,
    /// It is complete and was about to get its real name.
    #[serde(default)]
    pub complete: bool,
    /// How much of it there was when the transfer stopped, to show while it is paused.
    #[serde(default)]
    pub have: u64,
}

impl Part {
    pub fn new(file: usize, path: String) -> Self {
        Self { file, path, broken: false, complete: false, have: 0 }
    }
}

/// The upload puts a save back: it is collected in a folder of its own and takes the save's place at the end.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Restore {
    pub user: String,
    pub name: String,
    /// Where the save from before was moved to.
    #[serde(default)]
    pub aside: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub kind: Kind,
    pub console: String,
    /// Upload: a path here, sent to `dest` on the PS3. Download: the other way round. `dest` is
    /// the final path of the file or folder itself, not the folder it goes in.
    pub source: String,
    pub dest: String,
    #[serde(default)]
    pub options: Options,
    #[serde(default)]
    pub restore: Option<Restore>,
    pub status: Status,
    /// Why it failed or is paused, or what it is waiting for.
    #[serde(default)]
    pub message: Option<String>,
    pub created: u64,
    /// Waits until this other one is done: an add-on is of no use without its game.
    #[serde(default)]
    pub after: Option<String>,
    #[serde(default)]
    pub finished: Option<u64>,
    /// Somebody wants it before the others: the smallest goes first.
    #[serde(default)]
    pub turn: i64,
    /// In a file of its own: it can be large, and the rest is saved after every file.
    #[serde(skip)]
    pub plan: Option<Arc<Plan>>,
    /// Files are sent in order: those before this one are done.
    #[serde(default)]
    pub next: usize,
    #[serde(default)]
    pub part: Option<Part>,
    /// Numbers the temporary names, so that none is ever used twice.
    #[serde(default)]
    pub part_count: u32,
    /// Temporary files left behind by breaks, removed at the end.
    #[serde(default)]
    pub leftovers: Vec<String>,
    /// Bytes of finished files.
    #[serde(default)]
    pub bytes_done: u64,
    #[serde(default)]
    pub skipped: usize,
    /// A move: all of the copy was found right, and the original is being deleted.
    #[serde(default)]
    pub clearing: bool,
    /// For good, also when PS3Upload is closed before what was unfinished is gone from the PS3.
    #[serde(default)]
    pub cancelled: bool,
    /// PS3Upload was closed before this was over; nobody paused it.
    #[serde(default)]
    pub closed: bool,
}

impl Job {
    pub fn total(&self) -> u64 {
        self.plan.as_ref().map_or(0, |p| p.files.iter().map(|f| f.size).sum())
    }

    /// The folder on the PS3 that is only there for this transfer, until it is done.
    pub fn own_folder(&self) -> Option<String> {
        let plan = self.plan.as_ref()?;
        match &plan.package {
            Some(package) => package.route.own_folder(),
            None => self.restore.as_ref().map(|_| paths::join(library::RESTORING, &self.id)),
        }
    }
}

/// A job as the app sees it: without the file list, with live figures.
#[derive(Debug, Clone, Serialize)]
pub struct View {
    pub id: String,
    pub kind: Kind,
    pub console: String,
    pub source: String,
    pub dest: String,
    pub options: Options,
    pub status: Status,
    pub message: Option<String>,
    pub created: u64,
    pub finished: Option<u64>,
    pub turn: i64,
    pub files_total: usize,
    pub files_done: usize,
    pub skipped: usize,
    pub links: usize,
    pub bytes_total: u64,
    pub bytes_done: u64,
    pub current: Option<String>,
    pub bytes_per_second: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    Go,
    Pause,
    Cancel,
}

/// Live figures of the running file.
#[derive(Default)]
pub struct Live {
    pub file_bytes: u64,
    /// Bytes of the finished files, and the most there ever was in all: whether a try got further.
    pub base: u64,
    pub best: u64,
    pub current: Option<String>,
    /// The PS3 answered at least once since the job was started.
    pub connected: bool,
    /// When a piece of what is there already was compared last.
    pub compared: Option<Instant>,
    /// (when, bytes moved since the job started): the last few seconds.
    samples: std::collections::VecDeque<(Instant, u64)>,
    moved: u64,
    /// When the last bytes moved, and how long they moved in all, without the breaks.
    last: Option<Instant>,
    busy: Duration,
}

/// Less than this says little about how fast a PS3 takes files, and many small files say something else.
const TELLING: u64 = 20_000_000;
const LARGE_FILE: u64 = 1_000_000;
/// A longer silence is a break, not a slow network.
const BREAK: Duration = Duration::from_secs(3);

const RATE_WINDOW: Duration = Duration::from_secs(5);

impl Live {
    pub fn moved(&mut self, bytes: u64) {
        self.moved += bytes;
        self.file_bytes += bytes;
        self.best = self.best.max(self.base + self.file_bytes);
        let now = Instant::now();
        let since = self.last.replace(now).map_or(Duration::ZERO, |t| now - t);
        self.busy += if since < BREAK { since } else { Duration::ZERO };
        if self.samples.back().is_none_or(|(t, _)| now - *t >= Duration::from_millis(200)) {
            self.samples.push_back((now, self.moved));
        }
        while self.samples.front().is_some_and(|(t, _)| now - *t > RATE_WINDOW) {
            self.samples.pop_front();
        }
    }

    fn rate(&self) -> Option<u64> {
        let (start, before) = self.samples.front()?;
        let time = start.elapsed().as_secs_f64();
        (time >= 0.5).then(|| ((self.moved - before) as f64 / time) as u64)
    }

    /// Bytes per second over all of it, once it was enough to tell.
    fn pace(&self) -> Option<u64> {
        let time = self.busy.as_secs_f64();
        (self.moved >= TELLING && time > 0.0).then(|| (self.moved as f64 / time) as u64)
    }
}

/// A failed one can go on.
fn needs_source(status: Status) -> bool {
    !matches!(status, Status::Done | Status::Cancelled)
}

fn plan_path(job: &Path) -> PathBuf {
    job.with_extension("files")
}

/// Lock order: `job`, then `live`.
pub struct Handle {
    pub job: Mutex<Job>,
    pub live: Mutex<Live>,
    pub signal: watch::Sender<Signal>,
    path: PathBuf,
    saving: Mutex<()>,
    /// What an upload that waits comes to, once that is added up. Its list is made when it starts.
    expected: OnceLock<u64>,
}

impl Handle {
    pub fn save(&self) {
        // One after the other, or an older state could be written over a newer one.
        let _alone = self.saving.lock().unwrap();
        let job = self.job.lock().unwrap().clone();
        if let Err(e) = store::save(&self.path, &job, false) {
            eprintln!("Could not save the transfer {}: {e}", job.id);
        }
    }

    pub fn set_plan(&self, plan: Plan) {
        if let Err(e) = store::save(&plan_path(&self.path), &plan, false) {
            eprintln!("Could not save a file list: {e}");
        }
        self.edit(|job| job.plan = Some(Arc::new(plan)));
    }

    pub fn edit<R>(&self, f: impl FnOnce(&mut Job) -> R) -> R {
        f(&mut self.job.lock().unwrap())
    }

    pub fn view(&self) -> View {
        let job = self.job.lock().unwrap();
        let live = self.live.lock().unwrap();
        let running = job.status == Status::Running;
        let files = job.plan.as_ref().map(|p| p.files.as_slice()).unwrap_or_default();
        let total = job.total();
        // A broken one may be gone from the PS3.
        let part = job.part.as_ref().filter(|p| !p.broken).map_or(0, |p| p.have);
        let unfinished = if running { live.file_bytes } else { part };
        View {
            id: job.id.clone(),
            kind: job.kind,
            console: job.console.clone(),
            source: job.source.clone(),
            dest: job.dest.clone(),
            options: job.options,
            status: job.status,
            message: job.message.clone(),
            created: job.created,
            finished: job.finished,
            turn: job.turn,
            files_total: files.len(),
            files_done: job.next,
            skipped: job.skipped,
            links: job.plan.as_ref().map_or(0, |p| p.links),
            bytes_total: match &job.plan {
                Some(_) => total,
                None => self.expected.get().copied().unwrap_or(0),
            },
            bytes_done: (job.bytes_done + unfinished).min(total),
            current: live.current.clone().filter(|_| running),
            bytes_per_second: running.then(|| live.rate()).flatten(),
        }
    }
}

/// What an upload belongs to.
#[derive(Default)]
struct Ties {
    restore: Option<Restore>,
    after: Option<String>,
}

pub struct Queue {
    dir: PathBuf,
    jobs: Mutex<BTreeMap<String, Arc<Handle>>>,
    wake: Notify,
    /// How fast each PS3 took large files so far, in bytes per second.
    speeds: Mutex<BTreeMap<String, u64>>,
    pub consoles: Arc<Consoles>,
    /// What came out of archives, and is sent from there.
    pub unpacked: Unpacks,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    NoSuchJob,
    /// Not possible in the state it is in.
    NotNow,
}

impl Queue {
    pub fn open(state: &Path, consoles: Arc<Consoles>) -> Arc<Self> {
        let dir = state.join("transfers");
        let mut jobs = BTreeMap::new();
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.extension().is_none_or(|e| e != "json") {
                continue;
            }
            let Some(mut job) = store::load::<Job>(&path) else { continue };
            job.plan = store::load(&plan_path(&path)).map(Arc::new);
            // A crash between the two files: this list may be another one, and shorter.
            if job.plan.as_ref().is_none_or(|p| p.files.len() < job.next) {
                // Without its list it starts from the beginning.
                (job.next, job.bytes_done, job.skipped) = (0, 0, 0);
            }
            let waits = matches!(job.status, Status::Running | Status::Queued);
            job.closed |= waits;
            // Stopped in the middle: nothing starts by itself, and what was being written then may
            // have been cut off.
            if job.status == Status::Running {
                job.status = Status::Paused;
                job.message = Some("PS3Upload was closed during this transfer".into());
                if let Some(part) = &mut job.part {
                    part.broken = true;
                }
            } else if job.status == Status::Queued {
                job.status = Status::Paused;
                job.message = None;
            }
            let cancelled = job.cancelled && needs_source(job.status);
            if cancelled {
                job.status = Status::Queued; // for what is left of it on the PS3
                job.message = None;
            }
            let handle = Self::handle(&dir, job);
            if cancelled {
                handle.signal.send_replace(Signal::Cancel);
            }
            jobs.insert(handle.edit(|j| j.id.clone()), handle);
        }
        let unpacked = Unpacks::open(dir.with_file_name("unpacked"));
        let speeds =
            Mutex::new(store::load(&dir.with_file_name("speeds.json")).unwrap_or_default());
        let jobs = Mutex::new(jobs);
        let queue = Self { dir, jobs, wake: Notify::new(), speeds, consoles, unpacked };
        inbox::tidy(&queue.inbox(), &queue.sources());
        queue.unpacked.tidy(&queue.sources());
        Arc::new(queue)
    }

    /// What the transfers that are not over read, on this computer.
    pub fn sources(&self) -> Vec<String> {
        let jobs: Vec<_> = self.jobs.lock().unwrap().values().cloned().collect();
        jobs.iter()
            .filter_map(|h| h.edit(|j| needs_source(j.status).then(|| j.source.clone())))
            .collect()
    }

    /// Whether it waits only because PS3Upload was closed.
    pub fn was_closed(&self, id: &str) -> bool {
        self.get(id).is_some_and(|h| h.edit(|j| j.closed && j.status == Status::Paused))
    }

    /// What to expect of that PS3: bytes per second, once something large was sent to it.
    pub fn speed(&self, console: &str) -> Option<u64> {
        self.speeds.lock().unwrap().get(console).copied()
    }

    fn learn_speed(&self, handle: &Handle) {
        if crate::pace::is_limited() {
            return; // that says nothing about the PS3
        }
        let telling = handle.edit(|j| {
            let files = j.plan.as_ref().map_or(0, |p| p.files.len() as u64);
            let large = files > 0 && j.total() / files >= LARGE_FILE;
            (j.kind == Kind::Upload && large).then(|| j.console.clone())
        });
        let pace = handle.live.lock().unwrap().pace();
        let (Some(console), Some(pace)) = (telling, pace) else { return };
        let mut speeds = self.speeds.lock().unwrap();
        // One bad evening must not count for ever, nor for everything.
        let next = speeds.get(&console).map_or(pace, |old| old / 2 + pace / 2);
        speeds.insert(console, next);
        if let Err(e) = store::save(&self.dir.with_file_name("speeds.json"), &*speeds, false) {
            eprintln!("Could not save how fast the PS3 is: {e}");
        }
    }

    pub fn inbox(&self) -> PathBuf {
        self.dir.with_file_name("inbox")
    }

    /// Its source is not needed any more.
    fn let_go(&self, handle: &Handle) {
        let (kind, source) = handle.edit(|j| (j.kind, j.source.clone()));
        // Another transfer may still want the same one.
        if kind == Kind::Upload && !self.sources().contains(&source) {
            inbox::forget(&self.inbox(), &source);
        }
    }

    fn handle(dir: &Path, job: Job) -> Arc<Handle> {
        Arc::new(Handle {
            path: dir.join(format!("{}.json", job.id)),
            saving: Mutex::new(()),
            job: Mutex::new(job),
            live: Mutex::default(),
            signal: watch::channel(Signal::Go).0,
            expected: OnceLock::new(),
        })
    }

    pub fn views(&self) -> Vec<View> {
        self.jobs.lock().unwrap().values().map(|h| h.view()).collect()
    }

    pub fn get(&self, id: &str) -> Option<Arc<Handle>> {
        self.jobs.lock().unwrap().get(id).cloned()
    }

    pub fn add(
        &self,
        kind: Kind,
        console: String,
        source: String,
        dest: String,
        options: Options,
    ) -> View {
        self.add_as(kind, console, source, options, None, |_| dest)
    }

    /// `dest` gets the places that downloads which are not over will still make.
    pub fn add_as(
        &self,
        kind: Kind,
        console: String,
        source: String,
        options: Options,
        restore: Option<Restore>,
        dest: impl FnOnce(&[String]) -> String,
    ) -> View {
        self.insert(kind, console, source, options, Ties { restore, after: None }, dest)
    }

    /// An upload that starts only once `after` is done, and is cancelled with it.
    pub fn add_after(
        &self,
        after: &str,
        console: String,
        source: String,
        dest: String,
        options: Options,
    ) -> View {
        let ties = Ties { restore: None, after: Some(after.into()) };
        self.insert(Kind::Upload, console, source, options, ties, |_| dest)
    }

    fn insert(
        &self,
        kind: Kind,
        console: String,
        source: String,
        options: Options,
        Ties { restore, after }: Ties,
        dest: impl FnOnce(&[String]) -> String,
    ) -> View {
        let mut jobs = self.jobs.lock().unwrap();
        let coming = |job: &mut Job| {
            (job.kind == Kind::Download && needs_source(job.status)).then(|| job.dest.clone())
        };
        let promised: Vec<String> = jobs.values().filter_map(|h| h.edit(coming)).collect();
        let dest = dest(&promised);
        // Ids sort in the order the transfers were added.
        let mut stamp = now_ms();
        while jobs.contains_key(&format!("{stamp:013}")) {
            stamp += 1;
        }
        let job = Job {
            id: format!("{stamp:013}"),
            kind,
            console,
            source,
            dest,
            options,
            restore,
            status: Status::Queued,
            message: after.is_some().then(|| "Starts when the game itself is there".into()),
            created: stamp,
            after,
            finished: None,
            turn: 0,
            plan: None,
            next: 0,
            part: None,
            part_count: 0,
            leftovers: vec![],
            bytes_done: 0,
            skipped: 0,
            clearing: false,
            cancelled: false,
            closed: false,
        };
        let handle = Self::handle(&self.dir, job);
        handle.save();
        let view = handle.view();
        if kind == Kind::Upload {
            let handle = handle.clone();
            // A folder can be large, and nobody waits for this.
            std::thread::spawn(move || {
                let source = PathBuf::from(handle.edit(|j| j.source.clone()));
                let until = Instant::now() + Duration::from_secs(60);
                if let Ok(Some((bytes, _))) = walk::weigh(&[source], until) {
                    let _ = handle.expected.set(bytes);
                }
            });
        }
        jobs.insert(view.id.clone(), handle);
        drop(jobs);
        self.wake.notify_one();
        view
    }

    fn change(&self, id: &str, f: impl FnOnce(&Handle, &mut Job) -> bool) -> Result<View, Refused> {
        let handle = self.get(id).ok_or(Refused::NoSuchJob)?;
        if !handle.edit(|job| f(&handle, job)) {
            return Err(Refused::NotNow);
        }
        handle.save();
        if handle.edit(|job| job.status == Status::Cancelled) {
            self.let_go(&handle);
        }
        self.wake.notify_one();
        Ok(handle.view())
    }

    pub fn pause(&self, id: &str) -> Result<View, Refused> {
        let view = self.pause_one(id)?;
        self.with_waiting(id, Self::pause_one);
        Ok(view)
    }

    fn pause_one(&self, id: &str) -> Result<View, Refused> {
        self.change(id, |h, job| match job.status {
            Status::Queued if !job.cancelled => {
                job.status = Status::Paused;
                true
            }
            // Cancelled is cancelled.
            Status::Running => h.signal.send_if_modified(|s| {
                let may = *s != Signal::Cancel;
                if may {
                    *s = Signal::Pause;
                }
                may
            }),
            _ => false,
        })
    }

    /// Goes on with a paused or failed transfer, and with the one it waits for.
    pub fn resume(&self, id: &str) -> Result<View, Refused> {
        let first = self.get(id).and_then(|h| h.edit(|j| j.after.clone()));
        if let Some(first) = first {
            let _ = self.resume_one(&first);
        }
        let view = self.resume_one(id)?;
        self.with_waiting(id, Self::resume_one);
        Ok(view)
    }

    /// Before all others that wait, and the ones that wait for it right after it.
    pub fn first(&self, id: &str) -> Result<View, Refused> {
        let turn = self.views().iter().map(|j| j.turn).min().unwrap_or(0).min(0) - 1;
        let to_front = |queue: &Self, id: &str| {
            queue.change(id, |_, job| {
                let can = job.status == Status::Queued;
                if can {
                    job.turn = turn;
                }
                can
            })
        };
        let before = self.get(id).and_then(|h| h.edit(|j| j.after.clone()));
        if let Some(before) = before {
            let _ = to_front(self, &before); // it may be there already
        }
        let view = to_front(self, id)?;
        self.with_waiting(id, to_front);
        Ok(view)
    }

    fn resume_one(&self, id: &str) -> Result<View, Refused> {
        self.change(id, |h, job| {
            let can = matches!(job.status, Status::Paused | Status::Failed) && !job.cancelled;
            if can {
                job.closed = false;
                job.status = Status::Queued;
                job.message = None;
                job.finished = None;
                h.signal.send_replace(Signal::Go);
            }
            can
        })
    }

    /// Stops it for good. The runner then removes the unfinished file from the PS3.
    /// The ones that wait for this one and are not over.
    fn waiting_for(&self, id: &str) -> Vec<String> {
        let jobs: Vec<_> = self.jobs.lock().unwrap().values().cloned().collect();
        let waits = |j: &mut Job| {
            (j.after.as_deref() == Some(id) && needs_source(j.status)).then(|| j.id.clone())
        };
        jobs.iter().filter_map(|h| h.edit(waits)).collect()
    }

    /// Cancels, pauses or resumes what waits for this one too.
    fn with_waiting(&self, id: &str, what: impl Fn(&Self, &str) -> Result<View, Refused>) {
        for id in self.waiting_for(id) {
            let _ = what(self, &id); // one that cannot stays as it is
        }
    }

    pub fn cancel(&self, id: &str) -> Result<View, Refused> {
        let view = self.cancel_one(id)?;
        self.with_waiting(id, Self::cancel_one);
        Ok(view)
    }

    fn cancel_one(&self, id: &str) -> Result<View, Refused> {
        self.change(id, |h, job| {
            if job.status.is_over() && job.status != Status::Failed {
                return false;
            }
            h.signal.send_replace(Signal::Cancel);
            job.cancelled = true;
            if job.status != Status::Running {
                let arrived = job.kind == Kind::Download && job.next > 0;
                let nothing = job.part.is_none() && job.leftovers.is_empty();
                let clean = nothing && job.own_folder().is_none() && !arrived;
                job.status = if clean { Status::Cancelled } else { Status::Queued };
                job.message = None;
                job.finished = Some(now_ms());
            }
            true
        })
    }

    /// What the transfers on the list still need on that PS3: their unfinished files and folders.
    pub fn needs(&self, console: &str) -> Vec<String> {
        let jobs: Vec<_> = self.jobs.lock().unwrap().values().cloned().collect();
        let of = |j: &mut Job| {
            let mine = j.console == console && needs_source(j.status);
            let part = j.part.as_ref().map(|p| p.path.clone());
            // The save that a restore took the place of: until the new one is there it is the only one.
            let aside = j.restore.as_ref().and_then(|r| r.aside.clone());
            let all = part.into_iter().chain(j.leftovers.iter().cloned()).chain(j.own_folder());
            let all = all.chain(aside);
            let ends = [j.dest.clone(), j.source.clone()];
            if mine {
                all.chain(ends).collect()
            } else {
                Vec::new()
            }
        };
        jobs.iter().flat_map(|h| h.edit(of)).collect()
    }

    /// Whether a transfer changes this place on the PS3 now, or installs something.
    pub fn works_on(&self, console: &str, path: &str) -> bool {
        let inside = |a: &str, b: &str| a == b || a.starts_with(&format!("{b}/"));
        let touches = |p: &str| inside(p, path) || inside(path, p);
        self.views().iter().any(|j| {
            j.console == console
                && j.status == Status::Running
                && (j.options.install
                    || j.kind != Kind::Download && touches(&j.dest)
                    || j.options.moves && touches(&j.source))
        })
    }

    /// Takes a transfer that is over off the list.
    pub fn remove(&self, id: &str) -> Result<(), Refused> {
        let mut jobs = self.jobs.lock().unwrap();
        let handle = jobs.get(id).cloned().ok_or(Refused::NoSuchJob)?;
        let (over, unfinished) = handle.edit(|j| {
            let nothing = j.part.is_none() && j.leftovers.is_empty() && j.own_folder().is_none();
            (j.status.is_over(), j.status == Status::Failed && !nothing)
        });
        // A failed one with a partial file must be cancelled first, which cleans up the PS3.
        if !over || unfinished {
            return Err(Refused::NotNow);
        }
        let _ = std::fs::remove_file(&handle.path);
        let _ = std::fs::remove_file(plan_path(&handle.path));
        jobs.remove(id);
        drop(jobs);
        self.let_go(&handle);
        Ok(())
    }

    fn next(&self) -> Option<Arc<Handle>> {
        let jobs = self.jobs.lock().unwrap();
        // One that is off the list was done or cancelled.
        let over = |id: String| jobs.get(&id).is_none_or(|h| h.edit(|j| j.status == Status::Done));
        let mut waiting: Vec<_> = jobs.values().collect();
        // Those of the same turn stay in the order they came in.
        waiting.sort_by_cached_key(|h| h.edit(|j| j.turn));
        waiting
            .into_iter()
            .find(|h| {
                let ready = h.edit(|j| j.after.clone()).is_none_or(over);
                let ready = ready || *h.signal.borrow() == Signal::Cancel;
                h.edit(|job| {
                    let start = ready && job.status == Status::Queued;
                    if start {
                        job.status = Status::Running;
                        job.message = None;
                    }
                    start
                })
            })
            .cloned()
    }

    pub async fn run(self: Arc<Self>) {
        loop {
            let Some(handle) = self.next() else {
                self.wake.notified().await;
                continue;
            };
            let base = handle.edit(|j| {
                let Job { kind, source, dest, bytes_done, .. } = &*j;
                log::note(&format!("{kind:?} starts: {source} -> {dest}, {bytes_done} bytes done"));
                *bytes_done
            });
            *handle.live.lock().unwrap() = Live { base, best: base, ..Live::default() };
            handle.save();
            // On its own: a mistake of ours in one transfer must not end all the others.
            let (one, consoles) = (handle.clone(), self.consoles.clone());
            // It ends with this one, when that is dropped.
            let mut alone = tokio::task::JoinSet::new();
            alone.spawn(async move { transfer::run(&one, &consoles).await });
            let run = alone.join_next().await.expect("one was started");
            let (status, message) = run.unwrap_or_else(|e| {
                log::note(&format!("A transfer ended by a mistake in PS3Upload: {e}"));
                let why = "Something went wrong in PS3Upload. Save a bug report, then try again";
                (Status::Failed, Some(why.into()))
            });
            self.learn_speed(&handle);
            *handle.live.lock().unwrap() = Live::default();
            let why = message.as_deref().map(|m| format!(": {m}")).unwrap_or_default();
            log::note(&format!("The transfer is {status:?}{why}"));
            handle.edit(|job| {
                job.status = status;
                job.message = message;
                job.finished = status.is_over().then(now_ms);
            });
            handle.save();
            if matches!(status, Status::Failed | Status::Paused) {
                self.with_waiting(&handle.edit(|j| j.id.clone()), Self::pause_one);
            }
            if !needs_source(status) {
                self.let_go(&handle);
                self.unpacked.tidy(&self.sources());
            }
        }
    }
}
