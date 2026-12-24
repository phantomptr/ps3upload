//! The desktop app: one window that shows the engine's own page. The engine runs inside this
//! program, so closing the app stops it; a transfer that was running can go on next time.
//! The page gets no access to Tauri's commands, and needs none.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::webview::NewWindowResponse;
use tauri::{WebviewUrl, WebviewWindowBuilder};

fn main() {
    let started = tauri::async_runtime::block_on(ps3upload_engine::start_or_join());
    tauri::Builder::default()
        .setup(move |app| {
            let port = started?;
            let url: tauri::Url = format!("http://127.0.0.1:{port}/").parse()?;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("PS3Upload")
                .inner_size(1180.0, 780.0)
                .min_inner_size(380.0, 520.0)
                .center()
                // This window is for the app's page only.
                .on_navigation(move |to| {
                    to.host_str() == Some("127.0.0.1") && to.port() == Some(port)
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("PS3Upload could not start");
}
