//! Installs a newer PS3Upload in the place of this one and starts it. The files come from our releases on GitHub, or
//! from their copies on SourceForge when GitHub cannot be reached, and only one that is signed with our key, for exactly the version it is offered as, is ever used
//! (`plugins.updater` in tauri.conf.json: the key, and `requireSignedVersion`).

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::Duration;

use ps3upload_engine::{log, newest};
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

/// Tells the new program that the old one was here a moment ago.
const AGAIN: &str = "PS3UPLOAD_UPDATED";

pub fn set_up(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if std::env::var_os(AGAIN).is_some() {
        std::env::remove_var(AGAIN);
        // The old one's engine may still answer: this one must not join it.
        for _ in 0..50 {
            if std::net::TcpStream::connect(("127.0.0.1", ps3upload_engine::PORT)).is_err() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    let settings = &app.config().plugins.0;
    let has_key = settings
        .get("updater")
        .is_some_and(|u| u["pubkey"].as_str().is_some_and(|k| !k.is_empty()));
    let appimage = std::env::var_os("APPIMAGE").is_some();
    if !has_key || !replaceable(&std::env::current_exe()?, appimage) {
        return Ok(());
    }
    app.plugin(tauri_plugin_updater::Builder::new().build())?;
    let app = app.clone();
    ps3upload_engine::update::offer(Box::new(move |tell| {
        let app = app.clone();
        Box::pin(async move {
            match install(&app, tell).await {
                Ok(()) => {
                    std::env::set_var(AGAIN, "1");
                    app.restart()
                }
                Err(e) => e.to_string(),
            }
        })
    }));
    Ok(())
}

/// Whether this copy was put there in a way that an update can repeat. Copies that run without being installed
/// are updated by hand, except on a Mac and as an AppImage, where the program is one thing that can be replaced.
fn replaceable(exe: &Path, appimage: bool) -> bool {
    let path = exe.to_string_lossy();
    if cfg!(target_os = "macos") {
        // Opened from the disk image, or moved out of the way by macOS because it was never put into a folder.
        path.contains(".app/Contents/MacOS/")
            && !path.starts_with("/Volumes/")
            && !path.contains("/AppTranslocation/")
    } else if cfg!(windows) {
        exe.with_file_name("uninstall.exe").exists()
    } else {
        appimage || path.starts_with("/usr/")
    }
}

/// A place that says nothing for so long does not answer.
const SILENCE: Duration = Duration::from_secs(20);
/// A download that gets less in each minute is taken from the other place: 20 KB a second.
const LEAST: u64 = 20 * 1024 * 60;
const MINUTE: Duration = Duration::from_secs(60);

type Failure = Box<dyn std::error::Error + Send + Sync>;

/// To try it with files of this computer; not in a release.
fn of_a_test(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|_| cfg!(debug_assertions))
}

/// GitHub first. When it does not answer, or its download breaks off or hardly moves, SourceForge has the same files
/// (`newest.rs`). Wherever a file comes from: only one with our signature, for the version it is offered as, is used.
async fn install(app: &AppHandle, tell: Box<dyn FnMut(u64, u64) + Send>) -> Result<(), Failure> {
    let mut updater = app
        .updater_builder()
        .configure_client(|c| c.connect_timeout(SILENCE).read_timeout(SILENCE));
    if let Some(from) = of_a_test("PS3UPLOAD_UPDATE_FROM").and_then(|u| u.parse().ok()) {
        updater = updater.endpoints(vec![from])?;
    }
    if let Some(key) = of_a_test("PS3UPLOAD_UPDATE_KEY") {
        updater = updater.pubkey(key);
    }
    let updater = updater.build()?;
    let (found, github) = match updater.check().await {
        Ok(found) => (found, true),
        Err(why) => {
            log::note(&format!("GitHub does not say what is new: {why}"));
            let list = newest::list()
                .await
                .map_err(|other| format!("GitHub: {why}. SourceForge: {other}"))?;
            (updater.restore_update(list)?, false)
        }
    };
    let Some(mut update) = found else {
        return Err("There is no newer version for this computer".into());
    };
    let mut places = vec![("GitHub", update.download_url.clone())];
    if let Some(copy) = newest::copy_of(update.download_url.as_str()) {
        // The one that just answered comes first.
        places.insert(usize::from(github), ("SourceForge", copy.parse()?));
    }
    let tell = Mutex::new(tell);
    let mut failed = Vec::new();
    let count = places.len();
    for (n, (place, address)) in places.into_iter().enumerate() {
        update.download_url = address;
        let got = AtomicU64::new(0);
        let work = update.download(
            |part, total| {
                let done = got.fetch_add(part as u64, Relaxed) + part as u64;
                (tell.lock().unwrap())(done, total.unwrap_or(0));
            },
            || {},
        );
        // Slow is better than nothing: the last one may take its time.
        let least = if n + 1 < count { LEAST } else { 0 };
        let why = match newest::unless_slow(work, &got, least, MINUTE).await {
            Some(Ok(file)) => {
                log::note(&format!("The update came from {place}"));
                return Ok(update.install(file)?);
            }
            Some(Err(why)) => format!("{place}: {why}"),
            None => format!("{place}: too slow"),
        };
        log::note(&format!("The update did not come from {why}"));
        failed.push(why);
    }
    Err(failed.join(". ").into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn only_a_copy_that_can_be_replaced() {
        assert!(replaceable(
            Path::new("/Applications/PS3Upload.app/Contents/MacOS/ps3upload-desktop"),
            false
        ));
        for no in [
            "/Volumes/PS3Upload/PS3Upload.app/Contents/MacOS/ps3upload-desktop",
            "/private/var/folders/x/AppTranslocation/1/d/PS3Upload.app/Contents/MacOS/ps3upload-desktop",
            "/src/target/release/ps3upload-desktop",
        ] {
            assert!(!replaceable(Path::new(no), false), "{no}");
        }
    }
}
