//! Copies from one place on the PS3 to another, on the PS3 itself: nothing of it goes over the network. Only our
//! helper can do that. As with an upload, a file gets its real name when all of it is there.

use std::collections::{HashMap, HashSet};

use ps3upload_core::ftp::{Entry, Ftp, FtpError};
use ps3upload_core::paths;

use crate::games;
use crate::jobs::{Existing, Handle};
use crate::transfer::{
    check, failed, finish_file, free_to_change, give_name, is_file, list_remote, make_tree,
    new_part, order, preflight, target, Step,
};
use crate::walk::Plan;

/// Small enough for a slow USB drive to be done with it before anybody gives up, and for Pause to act.
const PIECE: u64 = 8 * 1024 * 1024;
/// How much of the end of an unfinished copy is compared before it goes on. For a move it is all of it.
const TAIL: u64 = 64 * PIECE;

pub const NEEDS_HELPER: &str = "Copying on the PS3 needs a newer PS3Upload there. Open it on the PS3, in the Game column, or restart the PS3 and open it again";

pub async fn run(handle: &Handle, ftp: &mut Ftp) -> Step<()> {
    let (source, dest, options) = handle.edit(|j| (j.source.clone(), j.dest.clone(), j.options));
    if !ftp.can_sum() {
        return Err(failed(NEEDS_HELPER));
    }
    if handle.edit(|j| j.clearing) {
        // It stopped while the original was being deleted: all of it was compared before that.
        let single = handle.edit(|j| j.plan.as_ref().is_some_and(|p| is_file(p)));
        return clear_source(handle, ftp, &source, single).await;
    }
    let plan = match handle.edit(|j| j.plan.clone()) {
        Some(plan) => {
            // Half of the old file and half of a new one is neither.
            if !same_as_planned(&list_remote(ftp, &source).await?, &plan) {
                return Err(failed(format!("{source} changed on the PS3 since this was started")));
            }
            plan
        }
        None => {
            handle.set_plan(list_remote(ftp, &source).await?);
            handle.edit(|j| j.plan.clone()).unwrap_or_default()
        }
    };
    free_to_change(ftp, &dest).await?;
    let first = handle.edit(|j| j.next);
    preflight(handle, ftp, &dest, &plan.files[first..]).await?;
    let single = is_file(&plan);
    let base = if single { paths::parent(&dest).to_string() } else { dest.clone() };
    let mut made = HashSet::new();
    for dir in std::iter::once(base).chain(plan.dirs.iter().map(|d| target(&dest, d))) {
        make_tree(ftp, &dir, &mut made).await?;
    }

    let mut known: HashMap<String, HashMap<String, Entry>> = HashMap::new();
    for index in order(handle, first, plan.files.len()) {
        check(handle)?;
        let file = &plan.files[index];
        let (from, to) = (target(&source, &file.rel), target(&dest, &file.rel));
        let dir = paths::parent(&to).to_string();
        if !known.contains_key(&dir) {
            let list = ftp.list(&dir).await?.ok_or_else(|| failed(format!("{dir} is gone")))?;
            let names = list.entries.into_iter().map(|e| (e.name.clone(), e)).collect();
            known.insert(dir.clone(), names);
        }
        let there = known[&dir].get(paths::name(&to));
        if there.is_some_and(|e| e.dir) {
            return Err(failed(format!("There is a folder with this name already: {to}")));
        }
        let same = there.is_some_and(|e| e.size == file.size);
        let again = index < first;
        // Finished before a break. A power cut or a drive pulled out can spoil it without changing its size, so
        // when the copy has to be right it is read again.
        if again
            && same
            && (!options.verify || same_there(handle, ftp, &from, &to, file.size).await?)
        {
            continue;
        }
        if same && !again && options.existing == Existing::SkipSameSize {
            finish_file(handle, true);
            continue;
        }
        handle.live.lock().unwrap().current = Some(paths::name(&to).to_string());
        copy_file(handle, ftp, index, &from, &to, file.size, options.verify).await?;
        let part = handle.edit(|j| j.part.as_ref().map(|p| p.path.clone())).unwrap_or_default();
        give_name(ftp, &part, &to, there.is_some()).await?;
        if again {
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
    if options.moves {
        clear_source(handle, ftp, &source, single).await?;
    }
    handle.save();
    Ok(())
}

async fn copy_file(
    handle: &Handle,
    ftp: &mut Ftp,
    index: usize,
    from: &str,
    to: &str,
    size: u64,
    verify: bool,
) -> Step<()> {
    let gone = |e: FtpError| match e {
        FtpError::Reply { .. } => failed(format!("{from} is not on the PS3 any more")),
        other => other.into(),
    };
    if ftp.copy_from(from).await.map_err(gone)? != size {
        return Err(failed(format!("{from} changed on the PS3 since this was started")));
    }
    let part = handle.edit(|j| j.part.clone()).filter(|p| p.file == index);
    let (path, mut at) = match part {
        Some(part) => {
            let have = ftp.size(&part.path).await?.unwrap_or(0).min(size) / PIECE * PIECE;
            let tail = if verify { have } else { TAIL };
            let first = have.saturating_sub(tail);
            let mut right = right_up_to(handle, ftp, from, &part.path, first, have).await?;
            if right == first {
                right = 0; // nothing of the end was right: no trust in the rest
            }
            (part.path, right)
        }
        None => (new_part(handle, index, to)?, 0),
    };
    handle.live.lock().unwrap().file_bytes = at;
    loop {
        check(handle)?;
        let (n, sum) = ftp.copy(&path, at, PIECE).await?;
        if n != PIECE.min(size - at) {
            return Err(failed(format!("{from} changed on the PS3 since this was started")));
        }
        if verify && n > 0 && ftp.sum(&path, at, n).await? != sum {
            return Err(failed(format!("{to} did not arrive correctly. Is the drive all right?")));
        }
        at += n;
        handle.live.lock().unwrap().moved(n);
        if at >= size {
            return Ok(());
        }
    }
}

/// Whether every file is still what it was when the copy began.
fn same_as_planned(now: &Plan, plan: &Plan) -> bool {
    let now: HashSet<_> = now.files.iter().map(|f| (&f.rel, f.size, f.modified)).collect();
    plan.files.iter().all(|f| now.contains(&(&f.rel, f.size, f.modified)))
}

/// Up to where two files on the PS3 are the same, looking from `at` on. Both are read there.
async fn right_up_to(
    handle: &Handle,
    ftp: &mut Ftp,
    from: &str,
    copy: &str,
    mut at: u64,
    end: u64,
) -> Step<u64> {
    while at < end {
        check(handle)?;
        handle.live.lock().unwrap().compared = Some(std::time::Instant::now());
        let n = PIECE.min(end - at);
        if ftp.sum(from, at, n).await? != ftp.sum(copy, at, n).await? {
            break;
        }
        at += n;
    }
    Ok(at)
}

async fn same_there(
    handle: &Handle,
    ftp: &mut Ftp,
    from: &str,
    copy: &str,
    size: u64,
) -> Step<bool> {
    handle.edit(|j| j.message = Some("Comparing the copy with the original...".into()));
    let right = right_up_to(handle, ftp, from, copy, 0, size).await;
    handle.edit(|j| j.message = None);
    Ok(right? == size)
}

/// Everything is at its new place. What came into the source since then stays, with its folders.
async fn clear_source(handle: &Handle, ftp: &mut Ftp, source: &str, single: bool) -> Step<()> {
    paths::check_remove(source).map_err(|e| failed(e.to_string()))?;
    let plan = handle.edit(|j| j.plan.clone()).unwrap_or_default();
    // Gone already: this is a second try.
    let there = if single { ftp.size(source).await?.is_some() } else { ftp.is_dir(source).await? };
    if !there {
        return Ok(());
    }
    let now = list_remote(ftp, source).await?;
    let known: HashSet<_> = plan.files.iter().map(|f| (&f.rel, f.size, f.modified)).collect();
    if now.files.iter().any(|f| !known.contains(&(&f.rel, f.size, f.modified))) {
        return Err(failed(format!(
            "Everything was copied, but {source} changed meanwhile, so it was not deleted"
        )));
    }
    if games::in_use(ftp, source).await? != games::Use::Free {
        return Err(failed(format!(
            "Everything was copied, but {source} is in use on the PS3, so it was not deleted. Close the game and go on"
        )));
    }
    handle.edit(|j| j.clearing = true);
    handle.save();
    if single {
        ftp.delete_file(source).await?;
    } else {
        ftp.delete_dir(source).await?;
    }
    Ok(())
}
