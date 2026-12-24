//! What happened, in a file next to the engine's own ones, for the bug report. The file has addresses
//! and names in it as they are; [`mask`] takes them out of what leaves this computer.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::jobs::now_ms;

const LARGEST: u64 = 512 * 1024;
static FILE: Mutex<Option<PathBuf>> = Mutex::new(None);

/// From now on notes go into `engine.log` in this folder.
pub fn open(dir: &Path) {
    *FILE.lock().unwrap() = Some(dir.join("engine.log"));
    note(&format!("PS3Upload {} started on {}", env!("CARGO_PKG_VERSION"), std::env::consts::OS));
}

/// One line. Never fails: a log must not stop the work.
pub fn note(text: &str) {
    let file = FILE.lock().unwrap();
    let Some(path) = file.as_ref() else { return };
    if std::fs::metadata(path).is_ok_and(|m| m.len() > LARGEST) {
        let _ = std::fs::rename(path, path.with_extension("old.log"));
    }
    let text: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let open = std::fs::File::options().create(true).append(true).open(path);
    let _ = open.and_then(|mut f| writeln!(f, "{} {text}", time(now_ms())));
}

/// The last `most` bytes of the log.
pub fn tail(most: usize) -> String {
    let file = FILE.lock().unwrap();
    let Some(path) = file.as_ref() else { return String::new() };
    let mut all = std::fs::read(path.with_extension("old.log")).unwrap_or_default();
    all.extend(std::fs::read(path).unwrap_or_default());
    String::from_utf8_lossy(&all[all.len().saturating_sub(most)..]).into_owned()
}

/// `2026-12-24 20:15:30.123`, in UTC.
pub fn time(ms: u64) -> String {
    let (days, rest) = ((ms / 86_400_000) as i64, ms % 86_400_000);
    // Days since 1970 to a date, counted in 400-year spans that start on a 1 March.
    let z = days + 719_468;
    let (era, day) = (z.div_euclid(146_097), z.rem_euclid(146_097));
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let m = (5 * day + 2) / 153;
    let (month, day) = (if m < 10 { m + 3 } else { m - 9 }, day - (153 * m + 2) / 5 + 1);
    let year = year + era * 400 + i64::from(month <= 2);
    let (h, min, s) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60);
    format!("{year:04}-{month:02}-{day:02} {h:02}:{min:02}:{s:02}.{:03}", rest % 1000)
}

/// Takes out addresses (network, hardware), long keys and ids, the home folder's path, and the given
/// words, each with what stands for it.
pub fn mask(text: &str, words: &[(String, String)]) -> String {
    let mut text = text.to_string();
    let mut words: Vec<_> = words.iter().filter(|(w, _)| w.len() > 2).cloned().collect();
    if let Some(home) = dirs::home_dir().and_then(|h| h.to_str().map(str::to_string)) {
        words.push((home, "~".into()));
    }
    words.sort_by_key(|(w, _)| std::cmp::Reverse(w.len()));
    for (word, instead) in &words {
        text = text.replace(word.as_str(), instead);
    }
    let mut out = String::with_capacity(text.len());
    let part = |c: char| c.is_ascii_hexdigit() || c == '.' || c == ':' || c == '-';
    let mut rest = text.as_str();
    while !rest.is_empty() {
        let end = rest.find(|c| !part(c)).unwrap_or(rest.len());
        if end > 0 {
            out.push_str(mask_part(&rest[..end]).as_ref());
            rest = &rest[end..];
        }
        let end = rest.find(part).unwrap_or(rest.len());
        out.push_str(&rest[..end]);
        rest = &rest[end..];
    }
    out
}

fn mask_part(part: &str) -> std::borrow::Cow<'_, str> {
    let core = part.trim_end_matches(['.', ':', '-']);
    let is_v4 = |t: &str| t.parse::<std::net::Ipv4Addr>().is_ok();
    let (host, port) = core.split_once(':').unwrap_or((core, ""));
    if is_v4(host) && host != "127.0.0.1" {
        let port = if port.is_empty() { String::new() } else { format!(":{port}") };
        return format!("[address]{port}{}", &part[core.len()..]).into();
    }
    let pairs = |by: char| core.split(by).count() == 6 && core.split(by).all(|p| p.len() == 2);
    let v6 = core.matches(':').count() >= 2 && core.parse::<std::net::Ipv6Addr>().is_ok();
    if pairs(':') || pairs('-') || v6 {
        return format!("[address]{}", &part[core.len()..]).into();
    }
    if core.split(['.', ':', '-']).any(|p| p.len() >= 32) {
        return "[number]".into();
    }
    part.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_the_time() {
        assert_eq!(time(0), "1970-01-01 00:00:00.000");
        assert_eq!(time(951_782_400_000), "2000-02-29 00:00:00.000");
        assert_eq!(time(1_798_146_930_123), "2026-12-24 21:15:30.123");
        assert_eq!(time(4_107_542_400_000), "2100-03-01 00:00:00.000");
    }

    #[test]
    fn takes_out_what_is_private() {
        let words = [("Bob's PS3".to_string(), "PS3 1".to_string())];
        let home = dirs::home_dir().unwrap();
        let text = format!(
            "{}/a.pkg to Bob's PS3 at 192.168.1.50:9140, 10.0.0.1. 00:11:22:aa:bb:cc fe80::1 {} v1.47.50h 4.93 12:30:01 127.0.0.1:80",
            home.display(),
            "ab".repeat(16)
        );
        assert_eq!(
            mask(&text, &words),
            "~/a.pkg to PS3 1 at [address]:9140, [address]. [address] [address] [number] v1.47.50h 4.93 12:30:01 127.0.0.1:80"
        );
        assert_eq!(mask("é 1.2.3.4é", &[]), "é [address]é");
    }
}
