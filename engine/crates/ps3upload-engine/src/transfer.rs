//! Carries out one transfer.
//!
//! An upload is written under a temporary name and gets its real one when its size (and, if
//! asked, its content) is right, so an existing file is replaced only by a complete one.
//!
//! After a break the PS3 may still be holding the old connection. When it gives up, it deletes
//! the file *by name*, possibly while the app is already going on with it. So the unfinished file
//! first gets a new name that the old connection does not know; if the PS3 does not allow that,
//! the file is started over under a new name.

use std::collections::{HashMap, HashSet};
use std::hash::Hasher;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use ps3upload_core::ftp::{Entry, Ftp, FtpError};
use ps3upload_core::paths;
use ps3upload_core::webman::{WebError, WebMan};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
use tokio::net::lookup_host;
use twox_hash::XxHash64 as Sum;

use crate::copy;
use crate::games;
use crate::helper;
use crate::install;
use crate::jobs::{now_ms, Existing, Handle, Kind, Options, Part, Restore, Signal, Status};
use crate::pace::Brake;
use crate::source::Source;
use crate::store::{Console, Consoles};
use crate::walk::{self, Plan, PlanFile, WalkError};
use crate::{library, log};

const BLOCK: usize = 256 * 1024;
/// How much of an unfinished file is compared before going on with it. After a break more: FTP has
/// no way to ask whether the data reached the drive, and the PS3 itself may have gone down.
const TAIL: u64 = 1024 * 1024;
const TAIL_BROKEN: u64 = 64 * TAIL;
/// Where the PS3 adds it up itself, much more is compared, a piece at a time.
const TAIL_SUM: u64 = 16 * TAIL;
const TAIL_SUM_BROKEN: u64 = 512 * TAIL;
const SUM_PIECE: u64 = 32 * TAIL;
/// Gives up after this long without getting any further. Long enough for a PS3 that restarts or a
/// router that does.
const PATIENCE: Duration = Duration::from_secs(5 * 60);
/// A PS3 that never answered is probably off: it gets this many tries.
const FIRST_TRIES: u32 = 2;
/// A try that lasted this long had a connection that held.
const HELD: Duration = Duration::from_secs(90);
const MOST_TRIES: u32 = 20;
/// A file whose size comes out wrong is sent again this many times.
const FILE_TRIES: u32 = 2;

pub enum Stop {
    Paused,
    Cancelled,
    /// The connection: try again.
    Lost(String),
    Failed(String),
}

pub type Step<T> = Result<T, Stop>;

impl From<FtpError> for Stop {
    fn from(e: FtpError) -> Self {
        if e.is_connection() {
            Stop::Lost(e.to_string())
        } else {
            Stop::Failed(e.to_string())
        }
    }
}

pub fn failed(what: impl Into<String>) -> Stop {
    Stop::Failed(what.into())
}

pub async fn address(host: &str, port: u16) -> Result<SocketAddr, String> {
    let mut found = lookup_host((host, port)).await.map_err(|e| format!("{host}: {e}"))?;
    found.next().ok_or_else(|| format!("{host} has no address"))
}

async fn resolve(console: &Console, port: u16) -> Result<SocketAddr, FtpError> {
    address(&console.host, port).await.map_err(|e| FtpError::Io(std::io::Error::other(e)))
}

/// Connects to our helper, which is started through the loader when it does not run yet. Without
/// either, to webMAN's FTP server.
pub async fn connect(console: &Console) -> Result<Ftp, FtpError> {
    if console.helper_port != 0 {
        let at = resolve(console, console.helper_port).await?;
        match Ftp::connect(at, None).await {
            Ok(ftp) if ftp.helper().is_some() => return Ok(ftp),
            // Nothing at all at this address: no need to try the other ports.
            Err(FtpError::Timeout) => return Err(FtpError::Timeout),
            // It runs, but has no room for another one now. Sent again, it would end what the others do.
            Err(e @ FtpError::Reply { code: 421, .. }) => return Err(e),
            _ => {}
        }
        if helper::start(console).await {
            for _ in 0..20 {
                tokio::time::sleep(Duration::from_millis(250)).await;
                if let Ok(ftp) = Ftp::connect(at, None).await {
                    return Ok(ftp);
                }
            }
        }
    }
    let at = resolve(console, console.ftp_port).await?;
    match Ftp::connect(at, console.password.as_deref()).await {
        Err(FtpError::Io(e))
            if console.helper_port != 0 && e.kind() == std::io::ErrorKind::ConnectionRefused =>
        {
            Err(FtpError::NotRunning)
        }
        other => other,
    }
}

pub fn check(handle: &Handle) -> Step<()> {
    match *handle.signal.borrow() {
        Signal::Go => Ok(()),
        Signal::Pause => Err(Stop::Paused),
        Signal::Cancel => Err(Stop::Cancelled),
    }
}

pub async fn run(handle: &Handle, consoles: &Consoles) -> (Status, Option<String>) {
    let id = handle.edit(|j| j.console.clone());
    let Some(console) = consoles.get(&id) else {
        if matches!(check(handle), Err(Stop::Cancelled)) {
            return (Status::Cancelled, None);
        }
        return (Status::Failed, Some("This PS3 is no longer in the list".into()));
    };
    let mut tries = 0;
    let mut since = Instant::now();
    loop {
        let before = progress(handle);
        let began = Instant::now();
        let quiet = consoles.is_left_alone(&id);
        let result = if let Err(stop) = check(handle) {
            Err(stop)
        } else if quiet {
            Err(Stop::Lost("The PS3 is restarting or turning off".into()))
        } else {
            attempt(handle, &console).await
        };
        let stop = match result {
            Ok(message) => return (Status::Done, message),
            Err(stop) => stop,
        };
        // What was counted for the unfinished file is counted again when it goes on.
        let have = std::mem::take(&mut handle.live.lock().unwrap().file_bytes);
        handle.edit(|j| j.part.iter_mut().for_each(|p| p.have = have));
        match stop {
            Stop::Paused => return (Status::Paused, None),
            Stop::Cancelled => return (Status::Cancelled, clean_up(handle, &console).await),
            Stop::Failed(why) => return (Status::Failed, Some(why)),
            Stop::Lost(why) => {
                tries += 1;
                if progress(handle) > before {
                    (tries, since) = (1, Instant::now());
                }
                // Comparing what is there already can take an hour, and is no progress, but the connection held.
                if let Some(held) = handle.live.lock().unwrap().compared.take() {
                    since = since.max(held);
                }
                if quiet {
                    (tries, since) = (0, Instant::now()); // it was not tried
                } else if began.elapsed() > HELD && tries < MOST_TRIES {
                    // Making and reading many folders over a slow line is no progress that counts, but it went on.
                    since = Instant::now();
                }
                let connected = handle.live.lock().unwrap().connected;
                if since.elapsed() > PATIENCE || (!connected && tries >= FIRST_TRIES) {
                    return (Status::Failed, Some(why));
                }
                handle.edit(|j| j.message = Some(format!("{why}. Trying again...")));
                handle.save();
                let wait = Duration::from_secs(1 << tries.min(4));
                let mut signal = handle.signal.subscribe();
                let _ = tokio::time::timeout(wait, signal.wait_for(|s| *s != Signal::Go)).await;
            }
        }
    }
}

/// The most that was ever across. A file that breaks at the same place every time does not count
/// as progress, so its tries run out.
fn progress(handle: &Handle) -> u64 {
    handle.live.lock().unwrap().best
}

/// Answers what is left to do on the PS3, if anything.
async fn attempt(handle: &Handle, console: &Console) -> Step<Option<String>> {
    check(handle)?;
    let mut ftp = match connect(console).await {
        // It is there and has no room for another connection now, as while a game runs.
        Err(e @ FtpError::Reply { code: 421, .. }) => {
            handle.live.lock().unwrap().connected = true;
            return Err(Stop::Lost(e.to_string()));
        }
        other => other?,
    };
    handle.live.lock().unwrap().connected = true;
    handle.edit(|j| j.message = None);
    let kind = handle.edit(|j| j.kind);
    let result = match kind {
        Kind::Upload => upload(handle, &mut ftp, console).await,
        Kind::Download => download(handle, &mut ftp).await.map(|()| None),
        Kind::Copy => copy::run(handle, &mut ftp).await.map(|()| None),
    };
    if result.is_ok() {
        ftp.quit().await;
    }
    result
}

/// Cancelled: removes what is unfinished. Done files stay, since they may have replaced others.
/// Says so when something could not be removed.
async fn clean_up(handle: &Handle, console: &Console) -> Option<String> {
    let (kind, part, leftovers) =
        handle.edit(|j| (j.kind, j.part.take(), std::mem::take(&mut j.leftovers)));
    let complete = part.as_ref().filter(|p| p.complete).map(|p| p.path.clone());
    let mut unfinished: Vec<String> = part.map(|p| p.path).into_iter().chain(leftovers).collect();
    // An install that did not get to its end: nobody knows of what is in that folder.
    let folder = handle.edit(|j| j.own_folder());
    unfinished.extend(folder.clone());
    if kind == Kind::Download {
        for path in unfinished {
            let _ = std::fs::remove_file(path);
        }
        let work = walk::unfinished(Path::new(&handle.edit(|j| j.dest.clone())));
        // What did arrive may be wanted; its name says that it is not everything.
        return work.is_dir().then(|| format!("What had arrived is in {}", work.display()));
    }
    if unfinished.is_empty() {
        return None;
    }
    let (dest, restore) = handle.edit(|j| (j.dest.clone(), j.restore.clone()));
    let aside = restore.and_then(|r| r.aside);
    let Ok(mut ftp) = connect(console).await else {
        let names: Vec<String> = aside.into_iter().chain(unfinished).collect();
        let names = names.join(", ");
        return Some(format!("The PS3 does not answer, so this may still be on it: {names}"));
    };
    // Between the old save and the new one: the old one goes back. While that does not work, nothing else goes away either.
    if let Some(old) = aside {
        let back = match ftp.is_dir(&dest).await {
            Ok(true) => true,
            Ok(false) => ftp.rename(&old, &dest).await.is_ok(),
            Err(_) => false,
        };
        if !back {
            return Some(format!("The save from before is on the PS3 in {old}"));
        }
    }
    // All of it came, and the one it replaces is gone already: then it is the only one.
    if let Some((path, name)) = complete
        .as_ref()
        .and_then(|p| Some((p, p.rsplit_once(".ps3up")?.0)))
        .filter(|_| folder.is_none())
    {
        match ftp.size(name).await {
            Ok(None) => {
                if ftp.rename(path, name).await.is_ok() {
                    unfinished.retain(|p| p != path);
                }
            }
            Ok(Some(_)) => {}
            Err(_) => {
                return Some(format!("The PS3 does not answer, so this may still be on it: {path}"))
            }
        }
    }
    for path in unfinished {
        let _ = if Some(&path) == folder.as_ref() {
            ftp.delete_dir(&path).await
        } else {
            ftp.delete_file(&path).await
        };
    }
    ftp.quit().await;
    None
}

pub fn target(dest: &str, rel: &str) -> String {
    if rel.is_empty() {
        dest.to_string()
    } else {
        paths::join(dest, rel)
    }
}

fn local_path(base: &Path, rel: &str) -> PathBuf {
    if rel.is_empty() {
        base.to_path_buf()
    } else {
        rel.split('/').fold(base.to_path_buf(), |p, part| p.join(part))
    }
}

// ---- upload ------------------------------------------------------------------------------------

async fn upload(handle: &Handle, ftp: &mut Ftp, console: &Console) -> Step<Option<String>> {
    let (source, dest, options) =
        handle.edit(|j| (PathBuf::from(&j.source), j.dest.clone(), j.options));
    let started = handle.edit(|j| j.plan.as_ref().map(|p| p.package.is_some()));
    if options.install && ftp.helper().is_some() && started != Some(false) {
        return install::run(handle, ftp, &source, options).await.map(Some);
    }
    if options.install && source.is_dir() {
        return Err(failed(
            "Copying a game folder into the PS3's Game menu needs PS3Upload open on the PS3",
        ));
    }
    if started == Some(true) {
        // webMAN answers, but only our helper can go on with a package that is being unpacked.
        return Err(FtpError::NotRunning.into());
    }
    if started.is_none() {
        let from = source.clone();
        let plan = tokio::task::spawn_blocking(move || walk::local(&from))
            .await
            .map_err(|e| failed(e.to_string()))?
            .map_err(|e| failed(format!("{}: {e}", source.display())))?;
        let name = source.file_name().and_then(|n| n.to_str()).unwrap_or("disc.iso");
        let split = options.split && is_file(&plan);
        handle.set_plan(if split { walk::in_parts(&plan, name) } else { plan });
    }
    if let Some(restore) = handle.edit(|j| j.restore.clone()) {
        return put_back(handle, ftp, &source, &dest, restore).await;
    }
    let is_file = send_tree(handle, ftp, &source, &dest, options).await?;
    if options.split {
        forget_later_parts(handle, ftp, &dest).await?;
    }
    if options.install && is_file {
        let addr = address(&console.host, console.http_port).await.map_err(failed)?;
        WebMan::new(addr)
            .install(&dest)
            .await
            .map_err(|e| match e {
                WebError::Timeout | WebError::Io(_) => failed(
                    "The package is on the PS3, but it did not say whether the install started. Look at the TV before you try again",
                ),
                other => failed(format!("The package is on the PS3, but: {other}")),
            })?;
    }
    Ok(None)
}

/// Another image with this name may have had more parts: the PS3 would take them for parts of this one.
async fn forget_later_parts(handle: &Handle, ftp: &mut Ftp, dest: &str) -> Step<()> {
    let plan = handle.edit(|j| j.plan.clone()).unwrap_or_default();
    let last = plan.files.last().and_then(|f| f.rel.rsplit_once('.'));
    let Some((name, Ok(last))) = last.map(|(name, n)| (name, n.parse::<u32>())) else {
        return Ok(());
    };
    for n in last + 1..32 {
        let path = paths::join(dest, &format!("{name}.{n}"));
        if ftp.size(&path).await?.is_none() {
            break;
        }
        ftp.delete_file(&path).await?;
    }
    Ok(())
}

/// A save's backup: all of it goes into a folder of its own, then the save that is there is moved aside and the
/// new one takes its place. Until then the PS3 keeps the save it has.
async fn put_back(
    handle: &Handle,
    ftp: &mut Ftp,
    source: &Path,
    dest: &str,
    mut restore: Restore,
) -> Step<Option<String>> {
    let (from, all_sent) = handle.edit(|j| {
        (j.own_folder().unwrap_or_default(), j.next >= j.plan.as_ref().map_or(0, |p| p.files.len()))
    });
    // The move may have been the last thing before a break.
    let moved = all_sent && !ftp.is_dir(&from).await? && ftp.is_dir(dest).await?;
    if !moved {
        send_tree(handle, ftp, source, &from, Options::default()).await?;
        // A game that runs would write its own over it later.
        if ftp.can_play() && games::running(ftp).await?.state != "menu" {
            return Err(failed("Something runs on the PS3 now. Close it first"));
        }
        if ftp.is_dir(dest).await? {
            let aside = library::aside(ftp, &restore.user, &restore.name, now_ms()).await?;
            restore.aside = Some(aside.clone());
            handle.edit(|j| j.restore = Some(restore.clone()));
            handle.save();
            ftp.rename(dest, &aside).await?;
        }
        if let Err(e) = ftp.rename(&from, dest).await {
            if let Some(aside) = restore.aside.as_ref().filter(|_| !e.is_connection()) {
                let _ = ftp.rename(aside, dest).await;
            }
            return Err(e.into());
        }
    }
    Ok(restore.aside.map(|old| format!("The save from before is on the PS3 in {old}")))
}

/// Not under a game that runs. Nothing known yet: in a moment it is.
pub async fn free_to_change(ftp: &mut Ftp, dest: &str) -> Step<()> {
    match games::in_use(ftp, dest).await? {
        games::Use::Free => Ok(()),
        games::Use::Unknown => Err(Stop::Lost("Something is starting on the PS3".into())),
        games::Use::Runs => Err(failed(games::RUNS)),
    }
}

/// Sends the files of the job's plan to `dest`. True when that is one single file.
pub async fn send_tree(
    handle: &Handle,
    ftp: &mut Ftp,
    source: &Path,
    dest: &str,
    options: Options,
) -> Step<bool> {
    let (plan, first) = handle.edit(|j| (j.plan.clone().unwrap_or_default(), j.next));
    free_to_change(ftp, dest).await?;
    preflight(handle, ftp, dest, &plan.files[first..]).await?;

    // Every folder from the drive down. What is in them already is read once, for the names that
    // are taken.
    let is_file = plan.files.len() == 1 && plan.files[0].rel.is_empty();
    let base = if is_file { paths::parent(dest) } else { dest };
    let mut made = HashSet::new();
    let wanted = std::iter::once(base.to_string()).chain(plan.dirs.iter().map(|d| target(dest, d)));
    for dir in wanted {
        make_tree(ftp, &dir, &mut made).await?;
    }

    let mut known: HashMap<String, HashMap<String, Entry>> = HashMap::new();
    let doubtful = match options.existing {
        Existing::SkipSameSize => first, // theirs may differ, and stays
        Existing::Replace if options.verify => 0,
        Existing::Replace => first_doubtful(&plan, first),
    };
    for index in order(handle, first, plan.files.len()) {
        let file = &plan.files[index];
        check(handle)?;
        let to = target(dest, &file.rel);
        let from = if file.inside.is_some() {
            source.to_path_buf()
        } else {
            local_path(source, &file.rel)
        };
        let dir = paths::parent(&to).to_string();
        if !known.contains_key(&dir) {
            let list = ftp.list(&dir).await?.ok_or_else(|| failed(format!("{dir} is gone")))?;
            let names = list.entries.into_iter().map(|e| (e.name.clone(), e)).collect();
            known.insert(dir.clone(), names);
        }
        let there = known[&dir].get(paths::name(&to));
        let again = index < first;
        if again && there.is_some_and(|e| !e.dir && e.size == file.size) {
            let now = tokio::fs::metadata(&from).await.ok();
            let same = |m: std::fs::Metadata| {
                walk::modified_ms(&m) == file.modified
                    && (file.inside.is_some() || m.len() == file.size)
            };
            let gone = now.is_none();
            let unchanged = now.is_none_or(same);
            // Sent before a break, and perhaps never written to the drive: a power cut leaves the right size.
            let looks = index >= doubtful && !gone && !file.keep && ftp.can_sum();
            if unchanged && (!looks || arrived_right(handle, ftp, index, &from, &to).await?) {
                continue;
            }
        }
        if there.is_some_and(|e| e.dir) {
            return Err(failed(format!("There is a folder with this name already: {to}")));
        }
        if there.is_some() && file.keep && !again {
            finish_file(handle, true);
            continue;
        }
        let same = there.is_some_and(|e| e.size == file.size);
        if same && !again && options.existing == Existing::SkipSameSize {
            finish_file(handle, true);
            continue;
        }
        handle.live.lock().unwrap().current = Some(paths::name(&to).to_string());
        send_file(handle, ftp, index, &from, &to, there.is_some(), options.verify).await?;
        if again {
            // It was counted the first time.
            handle.edit(|j| j.part = None);
            handle.live.lock().unwrap().file_bytes = 0;
            handle.save();
        } else {
            finish_file(handle, false);
        }
    }

    for old in handle.edit(|j| std::mem::take(&mut j.leftovers)) {
        let _ = ftp.delete_file(&old).await;
    }
    handle.save();
    Ok(is_file)
}

/// From here on the finished files are read again after a break: the last ones that arrived, which the PS3 may not have
/// written to its drive yet when its power went.
fn first_doubtful(plan: &Plan, next: usize) -> usize {
    let mut bytes = 0;
    let mut recent = |f: &PlanFile| {
        bytes += f.size;
        bytes <= TAIL_SUM_BROKEN
    };
    // The one before the break always.
    let count = plan.files[..next].iter().rev().take_while(|f| recent(f)).count().max(1);
    next.saturating_sub(count)
}

/// Compares a finished file on the PS3 with the one here.
async fn arrived_right(
    handle: &Handle,
    ftp: &mut Ftp,
    index: usize,
    from: &Path,
    to: &str,
) -> Step<bool> {
    let io = |e: std::io::Error| failed(format!("{}: {e}", from.display()));
    let (mut file, _) = open_source(handle, index, from).await.map_err(io)?;
    let (size, _) = file.state().await.map_err(io)?;
    same_file(handle, ftp, to, size, &mut file).await
}

/// The unfinished file, then those not sent yet, then the finished ones once more: someone may have
/// deleted or changed them since, here or on the PS3.
pub fn order(handle: &Handle, next: usize, count: usize) -> Vec<usize> {
    let unfinished = handle.edit(|j| j.part.as_ref().map(|p| p.file)).filter(|f| *f < next);
    let rest = (next..count).chain(0..next).filter(|i| Some(*i) != unfinished);
    unfinished.into_iter().chain(rest).collect()
}

pub fn finish_file(handle: &Handle, skipped: bool) {
    handle.edit(|j| {
        j.part = None;
        j.skipped += usize::from(skipped);
        j.bytes_done += j.plan.as_ref().and_then(|p| p.files.get(j.next)).map_or(0, |f| f.size);
        j.next += 1;
        let mut live = handle.live.lock().unwrap();
        live.file_bytes = 0;
        live.base = j.bytes_done;
        live.best = live.best.max(j.bytes_done);
    });
    handle.save();
}

pub async fn preflight(handle: &Handle, ftp: &mut Ftp, dest: &str, files: &[PlanFile]) -> Step<()> {
    for file in files {
        let to = target(dest, &file.rel);
        // The temporary name is longer, and must fit too.
        paths::check_ours(&to).map_err(|e| failed(e.to_string()))?;
        if paths::is_fat(&to) && file.size > paths::FAT32_MAX_FILE {
            return Err(failed(format!(
                "{} is larger than 4 GB, which a USB drive or memory card for the PS3 (FAT32) cannot hold. Send it to the internal drive",
                paths::name(&to)
            )));
        }
    }
    if paths::is_fat(dest) {
        // FAT32 takes "a" and "A" for one file: the second would replace the first.
        let mut names = HashSet::new();
        if let Some(twin) = files.iter().find(|f| !names.insert(f.rel.to_lowercase())) {
            return Err(failed(format!(
                "Two files differ only in upper and lower case, which a USB drive or memory card cannot hold: {}",
                twin.rel
            )));
        }
    }
    let volume = paths::volume(dest);
    let root = ftp.list("/").await?.ok_or_else(|| failed("The PS3 does not list its drives"))?;
    let Some(drive) = root.entries.iter().find(|e| e.name == volume[1..]) else {
        return Err(failed(format!("This drive is not connected to the PS3: {volume}")));
    };
    find_part(handle, ftp, files).await?;
    let (part, skips) =
        handle.edit(|j| (j.part.clone(), j.options.existing == Existing::SkipSameSize));
    let have = match part {
        Some(part) => ftp.size(&part.path).await?.unwrap_or(0),
        None => 0,
    };
    let need = files.iter().map(|f| f.size).sum::<u64>().saturating_sub(have);
    // When files may be skipped the need is not known yet; the PS3 then says when it is full.
    if drive.size > 0 && need > drive.size && !skips {
        return Err(failed(format!(
            "Not enough space on {volume}: {} needed, {} free",
            size_text(need),
            size_text(drive.size)
        )));
    }
    Ok(())
}

/// The connection broke just as the unfinished file got another name: then it still has the one before.
async fn find_part(handle: &Handle, ftp: &mut Ftp, files: &[PlanFile]) -> Step<()> {
    let (part, first) = handle.edit(|j| (j.part.clone(), j.next));
    let Some(part) = part.filter(|p| !p.complete) else { return Ok(()) };
    let whole = part.file.checked_sub(first).and_then(|i| files.get(i)).map_or(0, |f| f.size);
    let Some((name, _)) = part.path.rsplit_once(".ps3up") else { return Ok(()) };
    if ftp.size(&part.path).await?.is_some() {
        return Ok(());
    }
    let before = handle.edit(|j| j.leftovers.clone());
    let of_it = |p: &&String| p.rsplit_once(".ps3up").is_some_and(|(of, _)| of == name);
    for old in before.iter().rev().filter(of_it) {
        // One that is all there was found wrong.
        if ftp.size(old).await?.is_some_and(|have| have > 0 && have < whole) {
            handle.edit(|j| {
                j.leftovers.retain(|p| p != old);
                if let Some(now) = &mut j.part {
                    let other = std::mem::replace(&mut now.path, old.clone());
                    now.broken = true;
                    j.leftovers.push(other);
                }
            });
            handle.save();
            return Ok(());
        }
    }
    Ok(())
}

pub fn size_text(bytes: u64) -> String {
    if bytes >= 1_000_000_000 {
        format!("{:.1} GB", bytes as f64 / 1e9)
    } else {
        format!("{:.1} MB", bytes as f64 / 1e6)
    }
}

pub async fn make_tree(ftp: &mut Ftp, dir: &str, made: &mut HashSet<String>) -> Step<()> {
    let volume = paths::volume(dir);
    let mut at = volume.to_string();
    for part in dir[volume.len()..].split('/').filter(|p| !p.is_empty()) {
        at = paths::join(&at, part);
        if made.insert(at.clone()) {
            ftp.make_dir(&at).await.map_err(|e| match Stop::from(e) {
                Stop::Failed(why) => failed(format!("The folder {at} could not be made. {why}")),
                other => other,
            })?;
        }
    }
    Ok(())
}

pub fn new_part(handle: &Handle, index: usize, to: &str) -> Step<String> {
    let path = handle.edit(|j| {
        j.part_count += 1;
        // With the job's number: two paused ones with the same goal must not share a file.
        let job = j.id.parse::<u64>().unwrap_or(0);
        format!("{to}.ps3up{job:x}-{}", j.part_count)
    });
    paths::check_ours(&path).map_err(|e| failed(e.to_string()))?;
    handle.edit(|j| {
        // Never lose track of a file that is on the PS3.
        let old = j.part.replace(Part::new(index, path.clone()));
        j.leftovers.extend(old.map(|p| p.path).filter(|p| !j.leftovers.contains(p)));
    });
    handle.save();
    Ok(path)
}

/// Where to go on with a file: the temporary file's path and how much of it is right.
async fn pick_up(
    handle: &Handle,
    ftp: &mut Ftp,
    index: usize,
    from: &mut Source,
    size: u64,
    to: &str,
) -> Step<(String, u64)> {
    let Some(part) = handle.edit(|j| j.part.clone()).filter(|p| p.file == index) else {
        return Ok((new_part(handle, index, to)?, 0));
    };
    let mut path = part.path;
    let tail = match (ftp.can_sum(), part.broken) {
        (true, true) => TAIL_SUM_BROKEN,
        (true, false) => TAIL_SUM,
        (false, true) => TAIL_BROKEN,
        (false, false) => TAIL,
    };
    if part.broken {
        let fresh = new_part(handle, index, to)?; // the old name becomes a leftover
        match ftp.rename(&path, &fresh).await {
            Ok(()) => path = fresh,
            Err(e) if e.is_connection() => {
                // Unknown whether it was renamed: the next try starts from the new name.
                handle.edit(|j| j.part.iter_mut().for_each(|p| p.broken = true));
                return Err(e.into());
            }
            Err(_) => return Ok((fresh, 0)),
        }
    }
    let have = ftp.size(&path).await?.unwrap_or(0);
    if ftp.can_sum() && have > 0 {
        let right = right_up_to(handle, ftp, &path, have.min(size), tail, from).await?;
        return Ok((path, right));
    }
    if have == 0
        || have > size
        || !same_content(ftp, &path, have.saturating_sub(tail), have, from, None).await?
    {
        return Ok((path, 0));
    }
    Ok((path, have))
}

/// Whether this piece of the PS3's file is the local one. The PS3 reads its own drive; only a number comes over.
async fn same_piece(
    ftp: &mut Ftp,
    path: &str,
    start: u64,
    end: u64,
    from: &mut Source,
) -> Step<bool> {
    let ours = async {
        from.seek(start).await?;
        let (mut hash, mut left) = (Sum::with_seed(0), end - start);
        let mut buf = vec![0u8; BLOCK];
        while left > 0 {
            let n = left.min(BLOCK as u64) as usize;
            from.read_exact(&mut buf[..n]).await?;
            hash.write(&buf[..n]);
            left -= n as u64;
        }
        std::io::Result::Ok(hash.finish())
    };
    let (ours, theirs) = tokio::join!(ours, ftp.sum(path, start, end - start));
    let theirs = theirs?; // first: a lost connection says nothing about the file
                          // Shorter than it was, or not readable: sending it says so.
    Ok(ours.is_ok_and(|sum| sum == theirs))
}

/// How much of an unfinished file is right. Of its last `tail` bytes every piece is compared; before a wrong one it
/// goes back until one is right, so that a power cut does not cost the whole file.
async fn right_up_to(
    handle: &Handle,
    ftp: &mut Ftp,
    path: &str,
    have: u64,
    tail: u64,
    from: &mut Source,
) -> Step<u64> {
    let first = have.saturating_sub(tail) / SUM_PIECE * SUM_PIECE;
    let mut at = first;
    while at < have {
        check(handle)?;
        handle.live.lock().unwrap().compared = Some(Instant::now());
        let end = (at + SUM_PIECE).min(have);
        if !same_piece(ftp, path, at, end, from).await? {
            break;
        }
        at = end;
    }
    if at == first && at > 0 && at < have {
        // None of them was right: look further back. `at` is where a right piece would end.
        for end in (1..=first / SUM_PIECE).rev().map(|n| n * SUM_PIECE) {
            check(handle)?;
            handle.live.lock().unwrap().compared = Some(Instant::now());
            if same_piece(ftp, path, end - SUM_PIECE, end, from).await? {
                return Ok(end);
            }
        }
        return Ok(0);
    }
    Ok(at)
}

/// Compares the PS3's file from `start` to `end` with the local one.
async fn same_content(
    ftp: &mut Ftp,
    path: &str,
    start: u64,
    end: u64,
    from: &mut Source,
    stop: Option<&Handle>,
) -> Step<bool> {
    let io = |e: std::io::Error| failed(e.to_string());
    from.seek(start).await.map_err(io)?;
    let mut down = ftp.retrieve(path, start).await?;
    let (mut theirs, mut ours) = (vec![0u8; BLOCK], vec![0u8; BLOCK]);
    let (mut at, mut same) = (start, true);
    // Read to the end even after a difference, so that the connection stays usable.
    loop {
        if let Some(handle) = stop {
            check(handle)?;
            handle.live.lock().unwrap().compared = Some(Instant::now());
        }
        let n = down.read(&mut theirs).await?;
        if n == 0 {
            break;
        }
        at += n as u64;
        if same && at <= end {
            same = from.read_exact(&mut ours[..n]).await.is_ok() && ours[..n] == theirs[..n];
        } else {
            same = false;
        }
    }
    down.finish().await?;
    Ok(same && at == end)
}

/// What a file of the plan is read from; for a part of a larger file also when that was changed last.
async fn open_source(
    handle: &Handle,
    index: usize,
    from: &Path,
) -> std::io::Result<(Source, Option<u64>)> {
    let inside = handle.edit(|j| {
        let plan = j.plan.as_ref()?;
        let file = plan.files.get(index)?;
        let (cipher, data_at) = match &plan.package {
            Some(package) => (Some(package.cipher.clone()), package.data_at),
            None => (None, 0), // a part of a disc image
        };
        Some((cipher, data_at, file.inside?, file.size, file.modified))
    });
    Ok(match inside {
        Some((cipher, data_at, start, size, modified)) => {
            (Source::inside(from, cipher, data_at, start, size).await?, Some(modified))
        }
        None => (Source::open(from).await?, None),
    })
}

async fn send_file(
    handle: &Handle,
    ftp: &mut Ftp,
    index: usize,
    from: &Path,
    to: &str,
    replaces: bool,
    verify: bool,
) -> Step<()> {
    let io = |e: std::io::Error| failed(format!("{}: {e}", from.display()));
    let (mut file, planned) = open_source(handle, index, from).await.map_err(io)?;
    let (size, modified) = file.state().await.map_err(io)?;
    if planned.is_some_and(|planned| planned != modified) {
        // Another package may have other files in other places.
        return Err(failed("This file was changed since the transfer started. Start it again"));
    }
    // Changed since the plan was made: what is on the PS3 already is of the old file.
    let changed = handle.edit(|j| {
        // Looked at first: with 100,000 files a copy of the list for each takes minutes.
        let file = j.plan.as_ref()?.files.get(index)?;
        if (file.size, file.modified) == (size, modified) {
            return None;
        }
        let mut plan = Arc::unwrap_or_clone(j.plan.clone()?);
        let file = plan.files.get_mut(index)?;
        if (file.size, file.modified) == (size, modified) {
            return None;
        }
        (file.size, file.modified) = (size, modified);
        let old = j.part.take().map(|p| p.path);
        j.leftovers.extend(old);
        Some(plan)
    });
    if let Some(plan) = changed {
        handle.set_plan(plan);
    }
    // The connection broke while it got its name: did it?
    let named = handle.edit(|j| j.part.clone()).filter(|p| p.file == index && p.complete);
    if let Some(part) = named {
        if ftp.size(&part.path).await?.is_none() && ftp.size(to).await? == Some(size) {
            return Ok(());
        }
    }

    for attempt in 1.. {
        let (path, start) = pick_up(handle, ftp, index, &mut file, size, to).await?;
        file.seek(start).await.map_err(io)?;
        handle.live.lock().unwrap().file_bytes = start;
        let clean = send_bytes(handle, ftp, &mut file, &path, start, size).await?;

        if file.state().await.map_err(io)? != (size, modified) {
            return Err(failed(format!("{} changed while it was being sent", from.display())));
        }
        let arrived = ftp.size(&path).await?;
        let right = clean
            && arrived == Some(size)
            && (!verify || same_file(handle, ftp, &path, size, &mut file).await?);
        if right {
            handle.edit(|j| j.part.iter_mut().for_each(|p| p.complete = true));
            handle.save();
            return give_name(ftp, &path, to, replaces).await;
        }
        // At once: a second one beside it may not have the room.
        let gone = ftp.delete_file(&path).await.is_ok();
        handle.edit(|j| {
            j.part = None;
            if !gone {
                j.leftovers.push(path.clone());
            }
        });
        if attempt >= FILE_TRIES {
            return Err(failed(format!("{to} did not arrive correctly, {attempt} times")));
        }
    }
    unreachable!()
}

/// A complete file gets its real name.
pub async fn give_name(ftp: &mut Ftp, path: &str, to: &str, replaces: bool) -> Step<()> {
    if replaces {
        let _ = ftp.delete_file(to).await;
    }
    let mut named = ftp.rename(path, to).await;
    // Someone put a file there since the folder was read.
    if matches!(named, Err(FtpError::Reply { .. })) && ftp.size(to).await?.is_some() {
        let _ = ftp.delete_file(to).await;
        named = ftp.rename(path, to).await;
    }
    named.map_err(|e| match Stop::from(e) {
        Stop::Failed(why) => failed(format!(
            "{to} is on the PS3 complete, but could not get its name (it is {path}). {why}"
        )),
        other => other,
    })
}

/// All of it once more.
async fn same_file(
    handle: &Handle,
    ftp: &mut Ftp,
    path: &str,
    size: u64,
    from: &mut Source,
) -> Step<bool> {
    handle.edit(|j| j.message = Some("Checking it on the PS3...".into()));
    let same = if ftp.can_sum() {
        right_up_to(handle, ftp, path, size, u64::MAX, from).await.map(|right| right == size)
    } else {
        same_content(ftp, path, 0, size, from, Some(handle)).await
    };
    handle.edit(|j| j.message = None);
    same
}

/// False when the PS3 wrote something else than what was sent.
async fn send_bytes(
    handle: &Handle,
    ftp: &mut Ftp,
    file: &mut Source,
    path: &str,
    start: u64,
    size: u64,
) -> Step<bool> {
    if start == size && size > 0 {
        return Ok(true);
    }
    // Until this ends cleanly, the file is one the PS3 may delete.
    let broken = |is: bool| {
        handle.edit(|j| j.part.iter_mut().for_each(|p| p.broken = is));
        handle.save();
    };
    broken(true);
    let mut up = ftp.store(path, start).await?;
    let mut buf = vec![0u8; BLOCK];
    let mut left = size - start;
    let mut stop = None;
    let mut hash = Sum::with_seed(0);
    let mut brake = Brake::default();
    while left > 0 {
        if let Err(e) = check(handle) {
            stop = Some(e);
            break;
        }
        let want = left.min(BLOCK as u64) as usize;
        let n = match file.read(&mut buf[..want]).await {
            Ok(0) => break, // shorter than it was: found by the check after
            Ok(n) => n,
            Err(e) => {
                stop = Some(failed(format!("This file could not be read: {e}")));
                break;
            }
        };
        if let Err(e) = up.write(&buf[..n]).await {
            return Err(up.failure(e).await.into());
        }
        hash.write(&buf[..n]);
        left -= n as u64;
        handle.live.lock().unwrap().moved(n as u64);
        brake.after(n).await;
    }
    let theirs = up.finish().await?;
    let clean = theirs.is_none_or(|sum| sum == hash.finish());
    if !clean {
        log::note("The PS3 wrote something else than what was sent. This file is sent again");
    }
    // When it is not clean, the next try looks at all of it.
    broken(!clean);
    stop.map_or(Ok(clean), Err)
}

// ---- download ----------------------------------------------------------------------------------

/// A folder is collected under another name and gets its own when it is complete.
async fn download(handle: &Handle, ftp: &mut Ftp) -> Step<()> {
    let (source, dest) = handle.edit(|j| (j.source.clone(), PathBuf::from(&j.dest)));
    let work = walk::unfinished(&dest);
    let old = handle.edit(|j| j.plan.clone().map(|p| (j.next >= p.files.len(), is_file(&p))));
    if old == Some((true, false)) && !work.exists() && dest.is_dir() {
        return Ok(()); // it got its name just before a break
    }
    let now = list_remote(ftp, &source).await?;
    if old.is_none() {
        handle.set_plan(now);
    } else {
        follow(handle, &dest, now)?;
    }
    // A game can write while its save is copied: files of two moments do not belong together.
    for _ in 0..4 {
        fetch_all(handle, ftp, &source, &dest).await?;
        if handle.edit(|j| j.plan.as_ref().is_some_and(|p| is_file(p))) {
            return Ok(());
        }
        let now = list_remote(ftp, &source).await?;
        if !follow(handle, &dest, now)? {
            let named = tokio::fs::rename(&work, &dest).await;
            return named.map_err(|e| failed(format!("{}: {e}", dest.display())));
        }
    }
    Err(failed(format!("{source} keeps changing on the PS3. Close the game there, then go on")))
}

pub fn is_file(plan: &Plan) -> bool {
    plan.files.len() == 1 && plan.files[0].rel.is_empty()
}

/// Where the files of a download go while it runs.
fn work_place(dest: &Path, plan: &Plan) -> PathBuf {
    if is_file(plan) {
        dest.to_path_buf()
    } else {
        walk::unfinished(dest)
    }
}

pub async fn list_remote(ftp: &mut Ftp, source: &str) -> Step<Plan> {
    walk::remote(ftp, source).await.map_err(|e| match e {
        WalkError::Ftp(e) => e.into(),
        other => failed(other.to_string()),
    })
}

/// Goes on with what is on the PS3 now: files that changed there since are fetched again, and those that are
/// gone go here too. True when there was anything like that.
fn follow(handle: &Handle, dest: &Path, now: Plan) -> Step<bool> {
    let (old, next, part) =
        handle.edit(|j| (j.plan.clone().unwrap_or_default(), j.next, j.part.clone()));
    let key = |f: &PlanFile| (f.rel.clone(), f.size, f.modified);
    let there: HashSet<_> = now.files.iter().map(key).collect();
    let known: HashSet<_> = old.files.iter().map(key).collect();
    if there == known && old.dirs == now.dirs {
        return Ok(false);
    }
    if is_file(&old) != is_file(&now) {
        return Err(failed("It changed on the PS3 since this transfer was started"));
    }
    let work = work_place(dest, &old);
    let (done, stale): (Vec<_>, Vec<_>) =
        old.files[..next.min(old.files.len())].iter().partition(|f| there.contains(&key(f)));
    for file in stale {
        let _ = std::fs::remove_file(local_path(&work, &file.rel));
    }
    for dir in old.dirs.iter().rev().filter(|d| !now.dirs.contains(d)) {
        let _ = std::fs::remove_dir(local_path(&work, dir));
    }
    let have: HashSet<_> = done.iter().map(|f| key(f)).collect();
    let rest = now.files.iter().filter(|f| !have.contains(&key(f)));
    let files: Vec<PlanFile> = done.iter().copied().chain(rest).cloned().collect();
    let part = part.and_then(|mut p| {
        let same = old.files.get(p.file).map(key);
        match files.iter().position(|f| Some(key(f)) == same) {
            Some(at) => {
                p.file = at;
                Some(p)
            }
            None => {
                let _ = std::fs::remove_file(&p.path);
                None
            }
        }
    });
    let (count, bytes) = (done.len(), done.iter().map(|f| f.size).sum());
    handle.set_plan(Plan { files, ..now });
    handle.edit(|j| {
        (j.next, j.bytes_done, j.part) = (count, bytes, part);
        let mut live = handle.live.lock().unwrap();
        (live.base, live.file_bytes) = (bytes, 0);
    });
    handle.save();
    Ok(true)
}

/// Whether the drive here takes "a" and "A" for one name, as those of a Mac and of Windows do.
fn ignores_case(folder: &Path) -> bool {
    let (one, other) = (folder.join(".ps3upload-a"), folder.join(".PS3UPLOAD-A"));
    if std::fs::File::create(&one).is_err() {
        return cfg!(any(windows, target_os = "macos"));
    }
    let same = other.exists();
    let _ = std::fs::remove_file(&one);
    same
}

/// Fetches the files of the job's plan that are not here yet.
async fn fetch_all(handle: &Handle, ftp: &mut Ftp, source: &str, dest: &Path) -> Step<()> {
    let (plan, first) = handle.edit(|j| (j.plan.clone().unwrap_or_default(), j.next));
    let io = |p: &Path, e: std::io::Error| failed(format!("{}: {e}", p.display()));
    let dest = work_place(dest, &plan);
    let base =
        if is_file(&plan) { dest.parent().unwrap_or(&dest).to_path_buf() } else { dest.clone() };
    for dir in std::iter::once(base).chain(plan.dirs.iter().map(|d| local_path(&dest, d))) {
        tokio::fs::create_dir_all(&dir).await.map_err(|e| io(&dir, e))?;
    }
    let mut names = HashSet::new();
    if let Some(twin) = plan.files.iter().find(|f| !names.insert(f.rel.to_lowercase())) {
        // On the PS3's own drive "a" and "A" are two files. Here the second would replace the first.
        if ignores_case(&dest) {
            return Err(failed(format!(
                "Two files differ only in upper and lower case, which this computer's drive cannot hold: {}",
                twin.rel
            )));
        }
    }
    for index in order(handle, first, plan.files.len()) {
        let file = &plan.files[index];
        check(handle)?;
        let to = local_path(&dest, &file.rel);
        let again = index < first;
        if again && tokio::fs::metadata(&to).await.is_ok_and(|m| m.len() == file.size) {
            continue;
        }
        debug_assert!(to.components().all(|c| c != Component::ParentDir));
        let from = target(source, &file.rel);
        let part = walk::unfinished(&to);
        handle.live.lock().unwrap().current = Some(paths::name(&from).to_string());
        let resumes = handle.edit(|j| {
            let same = j.part.as_ref().is_some_and(|p| p.file == index);
            let path = part.to_string_lossy().into_owned();
            j.part = Some(Part::new(index, path));
            same
        });
        handle.save();
        fetch_file(handle, ftp, &from, &part, file.size, resumes).await?;
        tokio::fs::rename(&part, &to).await.map_err(|e| io(&to, e))?;
        if again {
            handle.edit(|j| j.part = None);
            handle.live.lock().unwrap().file_bytes = 0;
            handle.save();
        } else {
            finish_file(handle, false);
        }
    }
    Ok(())
}

async fn fetch_file(
    handle: &Handle,
    ftp: &mut Ftp,
    from: &str,
    part: &Path,
    size: u64,
    resumes: bool,
) -> Step<()> {
    let io = |e: std::io::Error| failed(format!("{}: {e}", part.display()));
    let mut open = tokio::fs::OpenOptions::new();
    open.read(true).write(true).create(true).truncate(!resumes);
    let mut file = open.open(part).await.map_err(io)?;
    let now = ftp.size(from).await?;
    if now != Some(size) {
        return Err(failed(format!("{from} changed on the PS3 since this transfer was started")));
    }
    let mut at = file.metadata().await.map_err(io)?.len();
    if at > size || (at > 0 && at < size && !tail_is_ours(ftp, from, at, &mut file).await?) {
        at = 0;
    }
    file.set_len(at).await.map_err(io)?;
    file.seek(SeekFrom::Start(at)).await.map_err(io)?;
    handle.live.lock().unwrap().file_bytes = at;
    if at < size {
        let mut down = ftp.retrieve(from, at).await?;
        let mut buf = vec![0u8; BLOCK];
        let mut brake = Brake::default();
        loop {
            if let Err(stop) = check(handle) {
                file.flush().await.map_err(io)?;
                return Err(stop); // the connection is dropped with it
            }
            let n = down.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).await.map_err(io)?;
            at += n as u64;
            handle.live.lock().unwrap().moved(n as u64);
            brake.after(n).await;
        }
        file.flush().await.map_err(io)?;
        down.finish().await?;
    }
    file.sync_all().await.map_err(io)?;
    if at != size {
        // Ended early without an error: go on from there on a new connection.
        return Err(Stop::Lost("The PS3 stopped sending".into()));
    }
    Ok(())
}

/// Compares the last bytes of an unfinished download. RETR sends everything from an offset, so
/// this stops reading after them and leaves the connection for a new one.
async fn tail_is_ours(ftp: &mut Ftp, from: &str, have: u64, file: &mut File) -> Step<bool> {
    let start = have.saturating_sub(64 * 1024);
    let mut ours = vec![0u8; (have - start) as usize];
    let io = |e: std::io::Error| failed(e.to_string());
    file.seek(SeekFrom::Start(start)).await.map_err(io)?;
    file.read_exact(&mut ours).await.map_err(io)?;
    let mut down = ftp.retrieve(from, start).await?;
    let mut theirs = vec![0u8; ours.len()];
    let mut got = 0;
    while got < theirs.len() {
        let n = down.read(&mut theirs[got..]).await?;
        if n == 0 {
            break;
        }
        got += n;
    }
    // The PS3 finds the data connection closed and answers 451; that is expected.
    let _ = down.finish().await;
    Ok(got == ours.len() && ours == theirs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn a_busy_helper_is_not_replaced() {
        let helper = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let loader = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let console: Console = serde_json::from_value(serde_json::json!({
            "id": "a", "name": "PS3", "host": "127.0.0.1", "ftp_port": 1,
            "helper_port": helper.local_addr().unwrap().port(),
            "loader_port": loader.local_addr().unwrap().port(),
        }))
        .unwrap();
        tokio::spawn(async move {
            let (mut c, _) = helper.accept().await.unwrap();
            c.write_all(b"421 Too many connections\r\n").await.unwrap();
        });
        let answer = connect(&console).await.err();
        assert!(matches!(answer, Some(FtpError::Reply { code: 421, .. })), "{answer:?}");
        // Another device's transfer would have ended with it.
        let asked = tokio::time::timeout(Duration::from_millis(300), loader.accept()).await;
        assert!(asked.is_err());
    }
}
