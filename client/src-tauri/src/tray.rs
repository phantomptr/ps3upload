//! Closing the window to the menu bar (Mac) or the system tray, as in PS5Upload. Off until somebody turns it on in Settings;
//! the page asks through the engine (engine: window.rs).
//!
//! - Mac: closing the window hides it and its Dock icon, and so does hiding the app (Cmd+H). The icon's menu, or opening the
//!   app again, brings it back. Making the window small stays the system's.
//! - Windows and Linux: closing, and if wanted making it small, hide the window. A click on the icon brings it back. Linux
//!   needs libayatana-appindicator3 or libappindicator3; without it a window is never hidden.
//!
//! Quit in the icon's menu, or Cmd+Q, ends PS3Upload.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

use ps3upload_engine::window::{self, Choice};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewWindow, WindowEvent};

const ICON: &str = "ps3upload";

static CLOSE: AtomicBool = AtomicBool::new(false);
static MINIMIZE: AtomicBool = AtomicBool::new(false);
/// When the window was told to close while transfers ran.
static ASKED: Mutex<Option<Instant>> = Mutex::new(None);

/// Once the window is there.
pub fn set_up(app: &AppHandle) {
    let (to_apply, to_show) = (app.clone(), app.clone());
    // This is the main thread; the page's wishes come from the engine's.
    let main = std::thread::current().id();
    window::offer(
        available(),
        Box::new(move |choice| {
            if std::thread::current().id() == main {
                return apply(&to_apply, choice);
            }
            let (done, wait) = mpsc::channel();
            let (app, choice) = (to_apply.clone(), choice.clone());
            let asked = to_apply.run_on_main_thread(move || {
                let _ = done.send(apply(&app, &choice));
            });
            asked.is_ok() && wait.recv_timeout(Duration::from_secs(5)).unwrap_or(false)
        }),
        Box::new(move || {
            let app = to_show.clone();
            let _ = to_show.run_on_main_thread(move || show(&app));
        }),
    );
    #[cfg(target_os = "macos")]
    when_hidden(app);
}

fn available() -> bool {
    #[cfg(target_os = "linux")]
    {
        // The library is looked for when the icon is made, which would panic without it.
        [
            "libayatana-appindicator3.so.1",
            "libappindicator3.so.1",
            "libayatana-appindicator3.so",
            "libappindicator3.so",
        ]
        .iter()
        // SAFETY: a system library, which the icon loads anyway.
        .any(|name| unsafe { libloading::Library::new(*name) }.is_ok())
    }
    #[cfg(not(target_os = "linux"))]
    true
}

fn apply(app: &AppHandle, choice: &Choice) -> bool {
    let _ = app.remove_tray_by_id(ICON);
    // Some Linux desktops have the library and fail all the same.
    let up = choice.is_on()
        && matches!(
            catch_unwind(AssertUnwindSafe(|| build(app, choice))),
            Ok(Ok(()))
        );
    let was = CLOSE.swap(up && choice.close, SeqCst) | MINIMIZE.swap(up && choice.minimize, SeqCst);
    if was && !up {
        // Nothing to come back from.
        show(app);
    }
    up || !choice.is_on()
}

fn build(app: &AppHandle, choice: &Choice) -> tauri::Result<()> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "show", &choice.show, true, None::<&str>)?,
            &MenuItem::with_id(app, "quit", &choice.quit, true, None::<&str>)?,
        ],
    )?;
    let icon = TrayIconBuilder::with_id(ICON)
        .tooltip("PS3Upload")
        .menu(&menu)
        // On a Mac a click opens the menu, elsewhere it shows the window.
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|icon, event| {
            let click = matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            );
            if click && !cfg!(target_os = "macos") {
                show(icon.app_handle());
            }
        });
    // Black, which macOS makes white in a dark menu bar.
    #[cfg(target_os = "macos")]
    let icon = icon.icon_templated(tauri::include_image!("icons/menu-bar.png"));
    #[cfg(not(target_os = "macos"))]
    let icon = match app.default_window_icon() {
        Some(picture) => icon.icon(picture.clone()),
        None => icon,
    };
    icon.build(app)?;
    Ok(())
}

pub fn show(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.set_dock_visibility(true);
        let _ = app.show();
    }
    if let Some(page) = app.get_webview_window("main") {
        let _ = page.unminimize();
        let _ = page.show();
        let _ = page.set_focus();
    }
}

fn hide(page: &WebviewWindow) {
    // Remote Play has no use for a window nobody sees, and the PS3 is free again.
    let _ = page.eval("window.ps3uploadHidden?.()");
    // A Mac's full screen would stay behind, black.
    if cfg!(target_os = "macos") && page.is_fullscreen().unwrap_or(false) {
        let _ = page.set_fullscreen(false);
        let page = page.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(1));
            let again = page.clone();
            let _ = page.run_on_main_thread(move || away(&again));
        });
        return;
    }
    away(page);
}

fn away(page: &WebviewWindow) {
    let _ = page.hide();
    #[cfg(target_os = "macos")]
    let _ = page.app_handle().set_dock_visibility(false);
}

pub fn on_event(page: &WebviewWindow, event: &WindowEvent) {
    match event {
        WindowEvent::CloseRequested { api, .. } if CLOSE.load(SeqCst) => {
            api.prevent_close();
            hide(page);
        }
        // An evening of sending must not end with one click. The second one counts, also when the page does not answer.
        WindowEvent::CloseRequested { api, .. } if window::is_sending() => {
            let mut asked = ASKED.lock().unwrap();
            if asked.is_none_or(|at| at.elapsed() > Duration::from_secs(15)) {
                *asked = Some(Instant::now());
                api.prevent_close();
                let _ = page.eval("window.ps3uploadClosing?.()");
            }
        }
        // How Windows and Linux tell that a window was made small.
        WindowEvent::Resized(_)
            if !cfg!(target_os = "macos")
                && MINIMIZE.load(SeqCst)
                && page.is_minimized().unwrap_or(false) =>
        {
            hide(page);
        }
        _ => {}
    }
}

/// Cmd+H, or Hide in the app's menu: the Dock icon goes too, as when the window is closed.
#[cfg(target_os = "macos")]
fn when_hidden(app: &AppHandle) {
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{msg_send, rc::Retained};
    use std::ptr::NonNull;

    let (Some(centers), Some(strings)) = (
        AnyClass::get(c"NSNotificationCenter"),
        AnyClass::get(c"NSString"),
    ) else {
        return;
    };
    let app = app.clone();
    let told = block2::RcBlock::new(move |_: NonNull<AnyObject>| {
        if CLOSE.load(SeqCst) {
            if let Some(page) = app.get_webview_window("main") {
                hide(&page);
            }
        }
    });
    // SAFETY: documented messages of Foundation, on the main thread. The center keeps a copy of the block, and what it
    // answers with, for as long as the app runs.
    unsafe {
        let center: Option<Retained<AnyObject>> = msg_send![centers, defaultCenter];
        let name: Option<Retained<AnyObject>> =
            msg_send![strings, stringWithUTF8String: c"NSApplicationDidHideNotification".as_ptr()];
        let (Some(center), Some(name)) = (center, name) else {
            return;
        };
        let none: *const AnyObject = std::ptr::null();
        let _: Option<Retained<AnyObject>> = msg_send![
            &*center,
            addObserverForName: &*name,
            object: none,
            queue: none,
            usingBlock: &*told
        ];
    }
}
