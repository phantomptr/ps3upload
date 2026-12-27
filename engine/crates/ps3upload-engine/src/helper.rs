//! Our helper for the PS3 (ps3/helper), which the engine carries inside and hands to the loader.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use ps3upload_core::ftp::{Ftp, FtpError};
use ps3upload_core::{discover, loader};

use crate::log;
use crate::store::Console;
use crate::transfer::{address, connect};

#[derive(rust_embed::RustEmbed)]
#[folder = "../../../ps3/dist"]
#[allow_missing = true]
struct Files;

/// Where the PS3's app (ps3/setup) keeps the loader that it starts.
const LOADER_ON_PS3: &str = "/dev_hdd0/game/PSUP00001/USRDIR/loader.sprx";

/// The version of what is inside, or `None` in a build without the PS3 part (`make -C ps3`).
pub fn version(of: &str) -> Option<String> {
    let file = Files::get(&format!("{of}.version"))?;
    Some(String::from_utf8_lossy(&file.data).trim().to_string())
}

/// One of our plugins for the PS3, when this build has them.
pub fn plugin(name: &str) -> Option<Vec<u8>> {
    Files::get(&format!("{name}.sprx")).map(|f| f.data.into_owned())
}

/// Newer only: two computers with different versions must not replace each other's helper in turns.
pub fn is_newer(ours: &str, theirs: &str) -> bool {
    let numbers = |v: &str| -> Option<Vec<u32>> { v.split('.').map(|n| n.parse().ok()).collect() };
    matches!((numbers(ours), numbers(theirs)), (Some(a), Some(b)) if a > b)
}

/// Whether the helper inside is newer than the one that runs on the PS3.
pub fn has_newer(running: &str) -> bool {
    version("helper").is_some_and(|ours| is_newer(&ours, running))
}

/// Consoles whose app has got the loader inside, and whether it runs already.
static RENEWED: Mutex<Option<HashMap<String, bool>>> = Mutex::new(None);

/// Puts a newer loader into the PS3's app, and has it take the place of the one that runs once the PS3 is in
/// its menu. The old file stays until the new one is complete.
pub async fn renew_loader(console: &Console, ftp: &mut Ftp) -> Result<(), FtpError> {
    let (Some(ours), Some(file)) = (version("loader"), Files::get("loader.sprx")) else {
        return Ok(());
    };
    let state = RENEWED.lock().unwrap().get_or_insert_default().get(&console.id).copied();
    let is = |runs| {
        RENEWED.lock().unwrap().get_or_insert_default().insert(console.id.clone(), runs);
    };
    if console.loader_port == 0 || state == Some(true) {
        return Ok(());
    }
    // A connection that broke, or a page that was closed, between the two steps below: the PS3 has only the new one,
    // under the wrong name, and would not start any loader.
    if state.is_none() {
        let new = format!("{LOADER_ON_PS3}.new");
        let whole = ftp.size(&new).await? == Some(file.data.len() as u64);
        if whole && ftp.size(LOADER_ON_PS3).await?.is_none() {
            ftp.rename(&new, LOADER_ON_PS3).await?;
            log::note("The loader's file on the PS3 has its name again");
        }
    }
    if state == Some(false) {
        is(take_its_place(ftp).await?);
        return Ok(());
    }
    let Ok(at) = address(&console.host, discover::name_port(console.loader_port)).await else {
        return Ok(());
    };
    let Some(running) = discover::loader_version(at).await else { return Ok(()) };
    // Only into the app that is there: a loader without it would never be started.
    if is_newer(&ours, &running) && ftp.size(LOADER_ON_PS3).await?.is_some() {
        let new = format!("{LOADER_ON_PS3}.new");
        let mut up = ftp.store(&new, 0).await?;
        up.write(&file.data).await?;
        up.finish().await?;
        if ftp.size(&new).await? != Some(file.data.len() as u64) {
            return Err(FtpError::Protocol("the new loader did not arrive whole".into()));
        }
        // To its end, also when the page that asked goes away.
        let mut own = connect(console).await?;
        let swap = tokio::spawn(async move {
            own.delete_file(LOADER_ON_PS3).await?;
            own.rename(&new, LOADER_ON_PS3).await?;
            own.quit().await;
            Ok::<_, FtpError>(())
        });
        swap.await.map_err(|e| FtpError::Protocol(e.to_string()))??;
        log::note(&format!("Loader {ours} was put on the PS3 in place of {running}"));
    }
    is(false);
    is(take_its_place(ftp).await?);
    Ok(())
}

/// True when the loader's file on the PS3 is the one that runs, or when nothing more can be done about it.
async fn take_its_place(ftp: &mut Ftp) -> Result<bool, FtpError> {
    match ftp.ask("XLOADER").await {
        Ok(answer) => {
            if answer.starts_with("slot") {
                log::note(&format!("The new loader runs: {answer}"));
            }
            Ok(true)
        }
        // A game runs, or something is installed: later.
        Err(FtpError::Reply { code: 550, .. }) => Ok(false),
        Err(FtpError::Reply { .. }) => Ok(true),
        Err(e) => Err(e),
    }
}

/// Not more often than this: a helper that crashes at once must not be sent again and again.
const REST: Duration = Duration::from_secs(60);
static SENT: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

/// Sends the helper to the PS3's loader. True when the loader started it.
pub async fn start(console: &Console) -> bool {
    let Some(file) = Files::get("helper.sprx").filter(|_| console.loader_port != 0) else {
        return false;
    };
    {
        let mut sent = SENT.lock().unwrap();
        let sent = sent.get_or_insert_default();
        if sent.get(&console.id).is_some_and(|at| at.elapsed() < REST) {
            return false;
        }
        sent.insert(console.id.clone(), Instant::now());
    }
    let Ok(at) = address(&console.host, console.loader_port).await else { return false };
    match loader::send(at, &file.data).await {
        Ok(answer) => {
            log::note(&format!("The helper was started: {answer}"));
            true
        }
        Err(e) => {
            if matches!(e, loader::LoadError::NotRunning(_)) {
                // Nothing was sent: it may be tried again as soon as the loader is there.
                SENT.lock().unwrap().get_or_insert_default().remove(&console.id);
            } else {
                log::note(&format!("The helper was not started: {e}"));
            }
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::is_newer;

    #[test]
    fn only_newer_ones() {
        assert!(is_newer("0.0.10", "0.0.9") && is_newer("1.0.0", "0.9.9"));
        assert!(
            !is_newer("0.0.1", "0.0.1") && !is_newer("0.0.1", "0.0.2") && !is_newer("x", "0.0.1")
        );
    }
}
