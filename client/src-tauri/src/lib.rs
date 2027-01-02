//! The app: one window that shows the engine's own page. The engine runs inside this program, on
//! computers and phones alike, so closing the app stops it; a transfer that was running can go on
//! next time. The page gets no access to Tauri's commands, and needs none.

#[cfg(target_os = "macos")]
mod smooth;
#[cfg(desktop)]
mod tray;
#[cfg(desktop)]
mod update;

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

/// Files over the window: the page has no other way to learn where they are (client/src/drop.tsx).
#[cfg(desktop)]
fn dropped(event: &tauri::DragDropEvent) -> Option<String> {
    let what = match event {
        tauri::DragDropEvent::Enter { .. } => "\"over\"".into(),
        tauri::DragDropEvent::Drop { paths, .. } => {
            let paths: Vec<_> = paths.iter().map(|p| p.to_string_lossy()).collect();
            serde_json::to_string(&paths).unwrap_or_else(|_| "[]".into())
        }
        tauri::DragDropEvent::Leave => "\"gone\"".into(),
        _ => return None, // every move of the mouse
    };
    Some(format!("window.ps3uploadDrop?.({what})"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(desktop)]
            update::set_up(app.handle())?;
            #[cfg(mobile)]
            folders(app)?;
            #[cfg(desktop)]
            let url = {
                // Hidden in the menu bar or the tray, and started again: that one comes back, and this one ends.
                if tauri::async_runtime::block_on(ps3upload_engine::show_the_other()) {
                    std::process::exit(0);
                }
                let port = tauri::async_runtime::block_on(ps3upload_engine::start_or_join())?;
                format!("http://127.0.0.1:{port}/")
            };
            #[cfg(mobile)]
            let url = tauri::async_runtime::block_on(ps3upload_engine::start_private())?;
            let url: Url = url.parse()?;
            let port = url.port();
            let (link, window) = (app.handle().clone(), app.handle().clone());
            let page = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                // This window is for the app's page only. On a phone a link that asks for a new
                // window comes here too.
                .on_navigation(move |to| {
                    let own = to.host_str() == Some("127.0.0.1") && to.port() == port;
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
            let page = page.build()?;
            #[cfg(target_os = "macos")]
            page.with_webview(|view| smooth::as_fast_as_the_screen(view.inner().cast()))?;
            #[cfg(desktop)]
            tray::set_up(app.handle());
            #[cfg(desktop)]
            page.clone().on_window_event(move |event| {
                tray::on_event(&page, event);
                let tauri::WindowEvent::DragDrop(event) = event else {
                    return;
                };
                if let Some(script) = dropped(event) {
                    let _ = page.eval(script);
                }
            });
            #[cfg(mobile)]
            let _ = page;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("PS3Upload could not start")
        .run(|_app, _event| {
            // Its icon in the Dock or Applications, while the window is hidden.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = _event
            {
                tray::show(_app);
            }
        });
}
