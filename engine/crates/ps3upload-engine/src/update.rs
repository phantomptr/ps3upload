//! Updating the app from its own page. The page only asks; the desktop app around this engine looks for the
//! newer version, checks its signature and puts it in place (client/src-tauri/src/update.rs). An engine without
//! that app (a server, a phone, one that another window joined) cannot, and says so.

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};

/// What the app does when it is asked: tells how many bytes of how many are there, and only ends when it did
/// not work. When it did, the app starts again.
pub type Install = Box<
    dyn Fn(Box<dyn FnMut(u64, u64) + Send>) -> Pin<Box<dyn Future<Output = String> + Send>>
        + Send
        + Sync,
>;

#[derive(Clone, Default, Debug, PartialEq, serde::Serialize)]
pub struct View {
    /// Whether the app can do it.
    pub can: bool,
    pub running: bool,
    pub done: u64,
    pub total: u64,
    /// Why the last try did not work.
    pub error: Option<String>,
}

pub struct Updater {
    install: Install,
    now: Mutex<View>,
}

static APP: OnceLock<Arc<Updater>> = OnceLock::new();

/// The app says once how it installs an update.
pub fn offer(install: Install) {
    let _ = APP.set(Updater::new(install));
}

pub fn view() -> View {
    APP.get().map(|u| u.view()).unwrap_or_default()
}

pub fn start() -> Result<View, String> {
    APP.get().ok_or("This PS3Upload cannot update itself")?.start()
}

impl Updater {
    fn new(install: Install) -> Arc<Self> {
        Arc::new(Self { install, now: Mutex::new(View { can: true, ..View::default() }) })
    }

    fn view(&self) -> View {
        self.now.lock().unwrap().clone()
    }

    fn start(self: &Arc<Self>) -> Result<View, String> {
        {
            let mut now = self.now.lock().unwrap();
            if now.running {
                return Err("The update is being installed already".into());
            }
            *now = View { can: true, running: true, ..View::default() };
        }
        let (me, at) = (self.clone(), self.clone());
        let work = (self.install)(Box::new(move |done, total| {
            let mut now = at.now.lock().unwrap();
            (now.done, now.total) = (done, total);
        }));
        tokio::spawn(async move {
            // On a task of its own: also when it breaks off, the page can try again.
            let why = tokio::spawn(work).await.unwrap_or_else(|e| e.to_string());
            crate::log::note(&format!("The update was not installed: {why}"));
            *me.now.lock().unwrap() = View { can: true, error: Some(why), ..View::default() };
        });
        Ok(self.view())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn one_at_a_time_and_again_after_a_failure() {
        let (go, wait) = tokio::sync::watch::channel(false);
        let app = Updater::new(Box::new(move |mut tell| {
            let mut wait = wait.clone();
            Box::pin(async move {
                tell(3, 10);
                let _ = wait.wait_for(|go| *go).await;
                "no network".into()
            })
        }));
        assert!(app.start().unwrap().running);
        assert!(app.start().is_err());
        let until = |what: fn(&View) -> bool| {
            let app = app.clone();
            async move {
                for _ in 0..500 {
                    if what(&app.view()) {
                        return app.view();
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(2)).await;
                }
                panic!("{:?}", app.view())
            }
        };
        let now = until(|v| v.done > 0).await;
        assert_eq!((now.running, now.done, now.total), (true, 3, 10));
        go.send(true).unwrap();
        let now = until(|v| !v.running).await;
        assert_eq!((now.can, now.error.as_deref()), (true, Some("no network")));
        assert!(app.start().is_ok());
    }

    #[test]
    fn without_the_app_there_is_nothing_to_offer() {
        assert!(!view().can);
        assert!(start().is_err());
    }
}
