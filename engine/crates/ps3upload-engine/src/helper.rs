//! Our helper for the PS3 (ps3/helper), which the engine carries inside and hands to the loader.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use ps3upload_core::loader;

use crate::store::Console;
use crate::transfer::address;

#[derive(rust_embed::RustEmbed)]
#[folder = "../../../ps3/dist"]
#[allow_missing = true]
struct Files;

/// The version inside, or `None` in a build without the PS3 part (`make -C ps3`).
pub fn version() -> Option<String> {
    let file = Files::get("helper.version")?;
    Some(String::from_utf8_lossy(&file.data).trim().to_string())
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
        Ok(_) => true,
        Err(e) => {
            if matches!(e, loader::LoadError::NotRunning(_)) {
                // Nothing was sent: it may be tried again as soon as the loader is there.
                SENT.lock().unwrap().get_or_insert_default().remove(&console.id);
            } else {
                eprintln!("The helper was not started: {e}");
            }
            false
        }
    }
}
