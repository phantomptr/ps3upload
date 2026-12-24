//! Our helper for the PS3 (ps3/helper), which the engine carries inside and hands to the loader.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use ps3upload_core::ftp::{Ftp, FtpError};
use ps3upload_core::{discover, loader};

use crate::log;
use crate::store::Console;
use crate::transfer::address;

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

/// Consoles whose app has got the loader inside already: it says its old version until the app is
/// opened again.
static RENEWED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Puts a newer loader into the PS3's app. It is used the next time the app is opened; the one that
/// runs now is left alone. The old file stays until the new one is complete.
pub async fn renew_loader(console: &Console, ftp: &mut Ftp) -> Result<(), FtpError> {
    let (Some(ours), Some(file)) = (version("loader"), Files::get("loader.sprx")) else {
        return Ok(());
    };
    if console.loader_port == 0 || RENEWED.lock().unwrap().contains(&console.id) {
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
        ftp.delete_file(LOADER_ON_PS3).await?;
        ftp.rename(&new, LOADER_ON_PS3).await?;
        log::note(&format!("Loader {ours} was put on the PS3 in place of {running}"));
    }
    RENEWED.lock().unwrap().push(console.id.clone());
    Ok(())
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
