//! Installs a newer PS3Upload in the place of this one and starts it. The files come from our releases on GitHub,
//! and only one that is signed with our key, for exactly the version it is offered as, is ever used
//! (`plugins.updater` in tauri.conf.json: the key, and `requireSignedVersion`).

use std::path::Path;
use std::time::Duration;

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

async fn install(
    app: &AppHandle,
    mut tell: Box<dyn FnMut(u64, u64) + Send>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    #[allow(unused_mut)]
    let mut updater = app.updater_builder();
    // To try it with files of this computer; not in a release.
    #[cfg(debug_assertions)]
    if let Some(from) = std::env::var("PS3UPLOAD_UPDATE_FROM")
        .ok()
        .and_then(|u| u.parse().ok())
    {
        updater = updater.endpoints(vec![from])?;
    }
    let Some(update) = updater.build()?.check().await? else {
        return Err("GitHub has no newer version for this computer".into());
    };
    let mut done = 0;
    update
        .download_and_install(
            move |n, total| {
                done += n as u64;
                tell(done, total.unwrap_or(0));
            },
            || {},
        )
        .await?;
    Ok(())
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
