//! Keeping PS3Upload open without its window: closing it leaves an icon in the menu bar (Mac) or the system tray. The page
//! asks, the desktop app around this engine does it (client/src-tauri/src/tray.rs), and what was chosen is kept here, so
//! that it holds before a page is there. An engine without that app cannot, and says so.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use crate::jobs::{self, Queue, Status};
use crate::store;

/// Off until somebody wants it. The words are those of the icon's menu, in the language of the page.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Choice {
    /// Closing the window hides it.
    pub close: bool,
    /// So does making it small. Not on a Mac: there it goes to the Dock.
    pub minimize: bool,
    pub show: String,
    pub quit: String,
}

impl Choice {
    pub fn is_on(&self) -> bool {
        self.close || self.minimize
    }

    fn with_words(mut self) -> Self {
        for (word, or) in [(&mut self.show, "Show PS3Upload"), (&mut self.quit, "Quit PS3Upload")] {
            let clean: String = word.chars().filter(|c| !c.is_control()).take(60).collect();
            *word = if clean.trim().is_empty() { or.into() } else { clean };
        }
        self
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct View {
    /// This is a desktop app's engine.
    pub can: bool,
    /// This desktop can show such an icon.
    pub available: bool,
    pub mac: bool,
    #[serde(flatten)]
    pub choice: Choice,
}

/// Does what was chosen; whether the icon is there now, or none is wanted.
pub type Apply = Box<dyn Fn(&Choice) -> bool + Send + Sync>;

pub struct Window {
    path: PathBuf,
    available: bool,
    apply: Apply,
    show: Box<dyn Fn() + Send + Sync>,
    now: Mutex<Choice>,
}

static APP: OnceLock<Window> = OnceLock::new();

/// The app says once how it hides and shows its window. What was chosen last time holds from here on.
pub fn offer(available: bool, apply: Apply, show: Box<dyn Fn() + Send + Sync>) {
    let _ = APP.set(Window::new(store::default_dir().join("window.json"), available, apply, show));
}

static QUEUE: OnceLock<Arc<Queue>> = OnceLock::new();

pub(crate) fn watch(queue: Arc<Queue>) {
    let _ = QUEUE.set(queue);
}

/// Whether closing PS3Upload now would stop a transfer.
pub fn is_sending() -> bool {
    let goes = |j: &jobs::View| matches!(j.status, Status::Running | Status::Queued);
    QUEUE.get().is_some_and(|q| q.views().iter().any(goes))
}

pub fn view() -> View {
    APP.get().map(Window::view).unwrap_or_default()
}

pub fn choose(choice: Choice) -> Result<View, String> {
    APP.get().ok_or("This PS3Upload has no window of its own")?.choose(choice)
}

/// Brings the window back, when it may be hidden: PS3Upload was started a second time.
pub fn bring() -> bool {
    APP.get().is_some_and(Window::bring)
}

impl Window {
    fn new(
        path: PathBuf,
        available: bool,
        apply: Apply,
        show: Box<dyn Fn() + Send + Sync>,
    ) -> Self {
        let mut last: Choice = store::load(&path).unwrap_or_default();
        // An icon that does not come up: the window must not be hidden where nobody finds it.
        if last.is_on() && !(available && apply(&last)) {
            last = Choice::default();
        }
        Self { path, available, apply, show, now: Mutex::new(last) }
    }

    fn view(&self) -> View {
        let choice = self.now.lock().unwrap().clone();
        View { can: true, available: self.available, mac: cfg!(target_os = "macos"), choice }
    }

    fn choose(&self, choice: Choice) -> Result<View, String> {
        {
            let mut now = self.now.lock().unwrap();
            let next = choice.with_words();
            if !(self.apply)(&next) {
                (self.apply)(&Choice::default());
                *now = Choice::default();
                return Err("The icon could not be shown. PS3Upload closes as usual".into());
            }
            store::save(&self.path, &next, false).map_err(|e| e.to_string())?;
            *now = next;
        }
        Ok(self.view())
    }

    fn bring(&self) -> bool {
        // Two windows would share one engine, and closing the first would end it for both.
        (self.show)();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};

    #[test]
    fn keeps_what_was_chosen_and_never_hides_without_an_icon() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("window.json");
        let works = Arc::new(AtomicBool::new(true));
        let shown = Arc::new(AtomicUsize::new(0));
        let open = || {
            let (works, shown) = (works.clone(), shown.clone());
            let apply: Apply = Box::new(move |c| !c.is_on() || works.load(SeqCst));
            let show = Box::new(move || {
                shown.fetch_add(1, SeqCst);
            });
            Window::new(path.clone(), true, apply, show)
        };
        let app = open();
        assert!(!app.view().choice.is_on() && app.bring());
        let wanted = Choice { close: true, quit: "Fin\n".into(), ..Choice::default() };
        let now = app.choose(wanted).unwrap().choice;
        assert_eq!((now.show.as_str(), now.quit.as_str()), ("Show PS3Upload", "Fin"));
        assert!(app.bring() && shown.load(SeqCst) == 2);
        assert_eq!(open().view().choice, now);

        works.store(false, SeqCst);
        assert!(!open().view().choice.is_on());
        assert!(app.choose(now).is_err());
        assert!(!app.view().choice.is_on());
    }

    #[test]
    fn without_the_app_there_is_no_window() {
        assert!(!view().can && !bring());
        assert!(choose(Choice::default()).is_err());
    }
}
