//! The app: one window that shows the engine's own page. The engine runs inside this program, on
//! computers and phones alike, so closing the app stops it; a transfer that was running can go on
//! next time. The page gets no access to Tauri's commands, and needs none.

use tauri::webview::NewWindowResponse;
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

/// A phone gives an app folders of its own, and has no home folder.
#[cfg(mobile)]
fn folders(app: &tauri::App) -> tauri::Result<()> {
    use tauri::Manager;
    let paths = app.path();
    let set = |name, dir: std::path::PathBuf| {
        let _ = std::fs::create_dir_all(&dir);
        std::env::set_var(name, dir);
    };
    set("PS3UPLOAD_STATE_DIR", paths.app_data_dir()?.join("engine"));
    // iPhone: the app's own folder in the Files app. Android: the phone's storage, once allowed.
    #[cfg(target_os = "ios")]
    {
        set("PS3UPLOAD_HOME", paths.document_dir()?);
        set("PS3UPLOAD_REPORT_DIR", paths.document_dir()?);
    }
    #[cfg(target_os = "android")]
    {
        std::env::set_var("PS3UPLOAD_HOME", "/storage/emulated/0");
        std::env::set_var("PS3UPLOAD_REPORT_DIR", "/storage/emulated/0/Download");
    }
    Ok(())
}

/// Our own project's pages open in the browser; no other site opens at all.
fn open_outside(app: &tauri::AppHandle, to: &Url) {
    let ours = [
        "https://github.com/phantomptr/ps3upload/",
        "https://discord.gg/fzK3xddtrM",
    ];
    if ours.iter().any(|o| to.as_str().starts_with(o)) {
        let _ = app.opener().open_url(to.as_str(), None::<&str>);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(mobile)]
            folders(app)?;
            let port = tauri::async_runtime::block_on(ps3upload_engine::start_or_join())?;
            let url: Url = format!("http://127.0.0.1:{port}/").parse()?;
            let (link, window) = (app.handle().clone(), app.handle().clone());
            let page = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                // This window is for the app's page only. On a phone a link that asks for a new
                // window comes here too.
                .on_navigation(move |to| {
                    let own = to.host_str() == Some("127.0.0.1") && to.port() == Some(port);
                    if !own {
                        open_outside(&link, to);
                    }
                    own
                })
                .on_new_window(move |to, _| {
                    open_outside(&window, &to);
                    NewWindowResponse::Deny
                });
            #[cfg(desktop)]
            let page = page
                .title("PS3Upload")
                .inner_size(1180.0, 780.0)
                .min_inner_size(380.0, 520.0)
                .center();
            page.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("PS3Upload could not start");
}
