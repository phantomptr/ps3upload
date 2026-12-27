//! The bug report: one text file with what helps to find a mistake, without addresses, passwords or keys.

use std::fmt::Write;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use ps3upload_core::ftp::{Ftp, FtpError};
use ps3upload_core::{discover, premo};
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;
use tokio::time::timeout;

use crate::jobs::{now_ms, Queue};
use crate::store::{Console, Consoles};
use crate::transfer::address;
use crate::{helper, log, walk};

const WAIT: Duration = Duration::from_secs(3);
const LOG: usize = 200 * 1024;
const PS3_FILE: usize = 64 * 1024;
/// What our programs write there, and the list of plugins the PS3 starts with.
const PS3_FILES: [&str; 3] = [
    "/dev_hdd0/tmp/ps3upload/setup.txt",
    "/dev_hdd0/tmp/ps3upload/loader.log",
    "/dev_hdd0/boot_plugins.txt",
];

/// Whether something answers there, and its first line. Not for the loader's port.
async fn greeting(at: SocketAddr, reads: bool) -> String {
    let mut stream = match timeout(WAIT, TcpStream::connect(at)).await {
        Ok(Ok(stream)) => stream,
        Ok(Err(e)) => return format!("no ({})", e.kind()),
        Err(_) => return "no answer".into(),
    };
    if !reads {
        return "open".into();
    }
    let mut first = [0; 100];
    let got = timeout(WAIT, stream.read(&mut first)).await;
    let n = got.ok().and_then(Result::ok).unwrap_or(0);
    let text = String::from_utf8_lossy(&first[..n]);
    format!("open: {}", text.lines().next().unwrap_or("says nothing"))
}

async fn read(ftp: &mut Ftp, path: &str) -> Result<String, FtpError> {
    let Some(size) = ftp.size(path).await? else { return Ok("(not there)".into()) };
    let from = size.saturating_sub(PS3_FILE as u64);
    let mut down = ftp.retrieve(path, from).await?;
    let (mut all, mut part) = (Vec::new(), [0; 8192]);
    while all.len() < 2 * PS3_FILE {
        match down.read(&mut part).await? {
            0 => break,
            n => all.extend(&part[..n]),
        }
    }
    down.finish().await?;
    Ok(String::from_utf8_lossy(&all).into_owned())
}

/// Only looks: nothing is started on the PS3 for this.
async fn console(out: &mut String, c: &Console) {
    let ports = [
        ("loader", if c.loader_port == 0 { 0 } else { discover::name_port(c.loader_port) }, true),
        ("helper", c.helper_port, true),
        ("controller", c.helper_port.saturating_add(2), false),
        ("Remote Play", premo::PORT, false),
        ("webMAN files", c.ftp_port, true),
        ("webMAN page", c.http_port, false),
    ];
    for (name, port, reads) in ports {
        let answer = match address(&c.host, port).await {
            _ if port < 3 => "not used".into(),
            Ok(at) => greeting(at, reads).await,
            Err(e) => e,
        };
        let _ = writeln!(out, "{name} ({port}): {answer}");
    }
    let at = address(&c.host, c.helper_port).await;
    let ftp = match at {
        Ok(at) if c.helper_port != 0 => Ftp::connect(at, None).await.ok(),
        _ => None,
    };
    let Some(mut ftp) = ftp.filter(|f| f.helper().is_some()) else {
        let _ = writeln!(out, "The helper does not answer, so there are no logs from the PS3.");
        return;
    };
    for path in PS3_FILES {
        let text = read(&mut ftp, path).await.unwrap_or_else(|e| format!("({e})"));
        let _ = writeln!(out, "\n--- {path}\n{}", text.trim_end());
    }
    ftp.quit().await;
}

/// The names, addresses and passwords of the PS3s, each with what stands for it.
pub fn private_words(consoles: &Consoles) -> Vec<(String, String)> {
    let mut words = Vec::new();
    for (i, c) in consoles.all().into_iter().enumerate() {
        let name = format!("PS3 {}", i + 1);
        words.push((c.host, format!("[{name}'s address]")));
        words.extend(c.password.map(|p| (p, "[password]".into())));
        // "PS3" alone, or an address: the first says nothing, the second goes with the others.
        if !name.starts_with(&c.name) {
            words.push((c.name, name));
        }
    }
    words
}

pub async fn text(consoles: &Consoles, queue: &Queue) -> String {
    let mut out = String::new();
    let part = |name: &str| helper::version(name).unwrap_or_else(|| "none".into());
    let _ = writeln!(
        out,
        "PS3Upload {} bug report, {} UTC\n{} {}\nInside: loader {}, helper {}, controller {}",
        env!("CARGO_PKG_VERSION"),
        log::time(now_ms()),
        std::env::consts::OS,
        std::env::consts::ARCH,
        part("loader"),
        part("helper"),
        part("play")
    );
    for (i, c) in consoles.all().iter().enumerate() {
        let _ = writeln!(out, "\n=== PS3 {}", i + 1);
        console(&mut out, c).await;
    }
    let _ = writeln!(out, "\n=== Transfers");
    for j in queue.views() {
        let _ = writeln!(
            out,
            "{:?} {:?}: {} -> {}, {}/{} files, {}/{} bytes, {:?}{}",
            j.kind,
            j.status,
            j.source,
            j.dest,
            j.files_done,
            j.files_total,
            j.bytes_done,
            j.bytes_total,
            j.options,
            j.message.map(|m| format!(", {m}")).unwrap_or_default()
        );
    }
    let _ = writeln!(out, "\n=== Log\n{}", log::tail(LOG));
    log::mask(&out, &private_words(consoles))
}

/// Into the Downloads folder: works the same in a browser and in the app's window.
pub fn save(text: &str) -> std::io::Result<PathBuf> {
    put("bug-report", "txt", text.as_bytes())
}

pub fn downloads() -> std::io::Result<PathBuf> {
    let dir = std::env::var_os("PS3UPLOAD_REPORT_DIR").map(PathBuf::from);
    let dir = dir.or_else(dirs::download_dir).or_else(dirs::home_dir);
    dir.ok_or_else(|| std::io::Error::other("there is no Downloads folder"))
}

/// Into the Downloads folder, under a name with the time in it that nothing has yet.
pub fn put(what: &str, ending: &str, bytes: &[u8]) -> std::io::Result<PathBuf> {
    let path = place(what, ending)?;
    std::fs::write(&path, bytes)?;
    Ok(path)
}

/// The path for `put`.
pub fn place(what: &str, ending: &str) -> std::io::Result<PathBuf> {
    let dir = downloads()?;
    let stamp: String = log::time(now_ms()).chars().take(19).filter(char::is_ascii_digit).collect();
    Ok(walk::free_name(&dir, &format!("PS3Upload-{what}-{stamp}.{ending}"), &[]))
}
