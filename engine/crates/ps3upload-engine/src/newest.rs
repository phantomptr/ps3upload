//! The newest PS3Upload where GitHub cannot be reached: SourceForge has a copy of every release
//! (https://sourceforge.net/projects/phantomptr/files/PS3Upload/, put there by a job of phantomptr/phantomptr).
//! What it says counts only when we signed it: `latest.json` with `latest.json.sig`, made by
//! scripts/release/collect.sh with the key for updates. An old list played back offers nothing, as it is not newer.

use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use serde_json::Value;
use tokio::time::timeout;

use crate::http;

/// The public half of the key for updates, as in client/src-tauri/tauri.conf.json (a test compares them).
const KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDY5ODY1ODNCOEJBQzBFNzMKUldSekRxeUxPMWlHYVNiMEh4TEdmNW84RVBzOXl6QXB1ZE4xSTNWbGhaQy9JMHdUaXlzVXZSNUsK";
/// The newest list, and a folder for every version. The job that copies the releases knows these names.
const COPIES: &str = "https://downloads.sourceforge.net/project/phantomptr/PS3Upload";
const RELEASES: &str = "https://github.com/phantomptr/ps3upload/releases/download/";
const LARGEST: usize = 1 << 20;

/// To try it with files of this computer; not in a release.
fn or_of_a_test(name: &str, usual: &str) -> String {
    let other = if cfg!(debug_assertions) { std::env::var(name).ok() } else { None };
    other.unwrap_or_else(|| usual.into())
}

async fn small(address: &str) -> Result<Vec<u8>, String> {
    let mut found = http::get(&http::Url::parse(address)?, 0, None).await?;
    let mut all = Vec::new();
    loop {
        let part = timeout(http::WAIT, found.answer.next()).await;
        let part = part.map_err(|_| "SourceForge stopped answering")?.map_err(|e| e.to_string())?;
        let Some(part) = part else { return Ok(all) };
        all.extend_from_slice(part);
        if all.len() > LARGEST {
            return Err("SourceForge sent something else".into());
        }
    }
}

/// The list of a release, when `signature` is ours, for exactly these bytes and for the version they name.
fn signed(key: &str, list: &[u8], signature: &[u8]) -> Option<Value> {
    let text = |b: &[u8]| String::from_utf8(STANDARD.decode(b.trim_ascii()).ok()?).ok();
    let signature = Signature::decode(&text(signature)?).ok()?;
    PublicKey::decode(&text(key.as_bytes())?).ok()?.verify(list, &signature, false).ok()?;
    let list: Value = serde_json::from_slice(list).ok()?;
    let version = format!("version:{}", list["version"].as_str()?);
    let mut says = signature.trusted_comment().split('\t');
    let ours = says.clone().any(|s| s == "file:latest.json") && says.any(|s| s == version);
    ours.then_some(list)
}

/// The newest release's `latest.json` from SourceForge.
pub async fn list() -> Result<Value, String> {
    let (key, at) =
        (or_of_a_test("PS3UPLOAD_UPDATE_KEY", KEY), or_of_a_test("PS3UPLOAD_COPIES", COPIES));
    // The two files are replaced one after the other: in between they do not belong together.
    for _ in 0..2 {
        let signature = small(&format!("{at}/latest.json.sig")).await?;
        let list = small(&format!("{at}/latest.json")).await?;
        if let Some(list) = signed(&key, &list, &signature) {
            return Ok(list);
        }
    }
    Err("What SourceForge has is not signed by PS3Upload".into())
}

/// Where SourceForge has the file that is at `address` on GitHub.
pub fn copy_of(address: &str) -> Option<String> {
    let (tag, name) = address.strip_prefix(RELEASES)?.split_once('/')?;
    let version = tag.strip_prefix('v')?;
    let fits = |s: &str| {
        !s.is_empty()
            && !s.starts_with('.')
            && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    let at = or_of_a_test("PS3UPLOAD_COPIES", COPIES);
    (fits(version) && fits(name)).then(|| format!("{at}/{version}/{name}"))
}

/// Does `work` as long as `got` grows by `least` in each `every`; else it is given up, and there is no answer.
pub async fn unless_slow<T>(
    work: impl Future<Output = T>,
    got: &AtomicU64,
    least: u64,
    every: Duration,
) -> Option<T> {
    tokio::pin!(work);
    loop {
        let before = got.load(Relaxed);
        if let Ok(done) = timeout(every, &mut work).await {
            return Some(done);
        }
        if got.load(Relaxed) < before + least {
            return None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Made with `tauri signer sign --app-version 9.8.7 latest.json` and a key that was thrown away.
    const TRIED: &str = include_str!("../tests/signed/key.pub");
    const LIST: &[u8] = include_bytes!("../tests/signed/latest.json");
    const SIGNATURE: &[u8] = include_bytes!("../tests/signed/latest.json.sig");
    const ANOTHER_NAME: &[u8] = include_bytes!("../tests/signed/another-name.sig");
    const ANOTHER_VERSION: &[u8] = include_bytes!("../tests/signed/another-version.sig");

    #[test]
    fn only_a_list_that_we_signed() {
        assert_eq!(signed(TRIED, LIST, SIGNATURE).unwrap()["version"], "9.8.7");
        assert!(signed(KEY, LIST, SIGNATURE).is_none(), "another key");
        let mut changed = LIST.to_vec();
        changed[20] ^= 1;
        assert!(signed(TRIED, &changed, SIGNATURE).is_none());
        // Ours too, but made for something else.
        assert!(signed(TRIED, LIST, ANOTHER_NAME).is_none());
        assert!(signed(TRIED, LIST, ANOTHER_VERSION).is_none());
        for no in [&b""[..], b"x", b"<html>", LIST] {
            assert!(signed(TRIED, LIST, no).is_none());
        }
    }

    #[test]
    fn the_key_is_the_apps() {
        let app = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../client/src-tauri/tauri.conf.json");
        let app: Value = serde_json::from_slice(&std::fs::read(app).unwrap()).unwrap();
        assert_eq!(app["plugins"]["updater"]["pubkey"], KEY);
        assert!(
            PublicKey::decode(&String::from_utf8(STANDARD.decode(KEY).unwrap()).unwrap()).is_ok()
        );
    }

    #[test]
    fn where_the_copy_is() {
        let on_github = format!("{RELEASES}v1.2.3/PS3Upload-1.2.3-mac-arm64.app.tar.gz");
        assert_eq!(
            copy_of(&on_github).unwrap(),
            format!("{COPIES}/1.2.3/PS3Upload-1.2.3-mac-arm64.app.tar.gz")
        );
        for no in ["https://a.b/v1/x", "v1.2.3/../x", "v1.2.3/a/b", "1.2.3/x", "v1.2.3/", "v../x"] {
            assert!(copy_of(no).is_none());
            assert!(copy_of(&format!("{RELEASES}{no}")).is_none(), "{no}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn gives_up_on_what_stands_still() {
        let minute = Duration::from_secs(60);
        let got = AtomicU64::new(0);
        let work = |seconds: u32, each: u64| {
            let got = &got;
            async move {
                for _ in 0..seconds {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    got.fetch_add(each, Relaxed);
                }
                seconds
            }
        };
        assert_eq!(unless_slow(work(300, 100), &got, 1000, minute).await, Some(300));
        assert_eq!(unless_slow(work(300, 1), &got, 1000, minute).await, None);
        assert_eq!(unless_slow(work(5, 0), &got, 1000, minute).await, Some(5));
    }
}
