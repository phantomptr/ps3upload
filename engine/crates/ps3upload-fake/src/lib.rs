//! A stand-in for a PS3 with webMAN MOD, backed by a folder. It copies the habits of webMAN's
//! source that decide whether an upload is safe (docs/WEBMAN.md), not just the FTP standard:
//!
//! - PASV waits for the data connection before the next command, and forgets REST
//! - an upload that ends early is answered 226 and kept; one that breaks is deleted, possibly
//!   long after the client came back ([`Faults::late_delete_ms`])
//! - RMD deletes everything inside; a rename onto an existing file fails
//! - at most two transfers at once

use std::collections::HashSet;
use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};

use tokio::fs;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio::task::JoinHandle;

/// Things to go wrong. Set them while it runs.
#[derive(Default)]
pub struct Faults {
    /// Break the connection once an upload has received this many bytes (one time). -1: never.
    pub cut_upload_after: AtomicI64,
    /// After a cut, the broken upload's file is deleted this much later, by path, like webMAN's
    /// thread that only notices when its receive times out.
    pub late_delete_ms: AtomicU64,
    /// The same, but at the worst moment: as soon as the next upload has begun to arrive.
    pub late_delete_in_next: AtomicBool,
    /// A cut leaves the partial file (the PS3 saw a clean end).
    pub cut_keeps_file: AtomicBool,
    /// Slows uploads down: pause per 64 KiB.
    pub upload_delay_ms: AtomicU64,
    /// Lose the last byte of every upload while answering 226.
    pub short_write: AtomicBool,
    /// Refuse to give an unfinished upload another unfinished name.
    pub no_rename: AtomicBool,
    /// Pretend a game is running: installs are refused.
    pub in_game: AtomicBool,
    pub full: AtomicBool,
}

pub struct State {
    pub root: PathBuf,
    pub faults: Faults,
    pub password: Option<String>,
    /// Every FTP command and web request, in order.
    pub log: Mutex<Vec<String>>,
    slots: Semaphore,
    doomed: Mutex<Option<PathBuf>>,
}

pub struct FakePs3 {
    pub ftp: SocketAddr,
    pub http: SocketAddr,
    pub state: Arc<State>,
    tasks: Vec<JoinHandle<()>>,
}

impl Drop for FakePs3 {
    fn drop(&mut self) {
        self.tasks.iter().for_each(JoinHandle::abort);
    }
}

impl FakePs3 {
    pub async fn start(root: &Path) -> io::Result<Self> {
        Self::start_on(root, 0, 0, None).await
    }

    pub async fn start_on(
        root: &Path,
        ftp_port: u16,
        http_port: u16,
        password: Option<String>,
    ) -> io::Result<Self> {
        for dir in ["dev_hdd0/game", "dev_hdd0/packages", "dev_hdd0/home/00000001/savedata"] {
            fs::create_dir_all(root.join(dir)).await?;
        }
        fs::create_dir_all(root.join("dev_usb000")).await?;
        let state = Arc::new(State {
            root: root.to_path_buf(),
            faults: Faults { cut_upload_after: AtomicI64::new(-1), ..Faults::default() },
            password,
            log: Mutex::default(),
            slots: Semaphore::new(2),
            doomed: Mutex::default(),
        });
        let ftp = TcpListener::bind((Ipv4Addr::LOCALHOST, ftp_port)).await?;
        let http = TcpListener::bind((Ipv4Addr::LOCALHOST, http_port)).await?;
        let (ftp_addr, http_addr) = (ftp.local_addr()?, http.local_addr()?);
        let (s1, s2) = (state.clone(), state.clone());
        let tasks = vec![
            tokio::spawn(async move {
                while let Ok((stream, _)) = ftp.accept().await {
                    tokio::spawn(ftp_client(stream, s1.clone()));
                }
            }),
            tokio::spawn(async move {
                while let Ok((stream, _)) = http.accept().await {
                    tokio::spawn(web_client(stream, s2.clone()));
                }
            }),
        ];
        Ok(Self { ftp: ftp_addr, http: http_addr, state, tasks })
    }

    pub fn local(&self, path: &str) -> PathBuf {
        self.state.local(path)
    }

    pub fn log(&self) -> Vec<String> {
        self.state.log.lock().unwrap().clone()
    }
}

impl State {
    fn local(&self, path: &str) -> PathBuf {
        // Tests and the demo only: still never step out of the folder.
        let parts = path.split('/').filter(|p| !p.is_empty() && *p != "." && *p != "..");
        self.root.join(parts.collect::<PathBuf>())
    }
}

async fn ftp_client(mut c: TcpStream, st: Arc<State>) -> Option<()> {
    let say = |s: String| format!("{s}\r\n").into_bytes();
    c.write_all(b"220 webMANftpd 1.47.50h MOD [NTFS:0]\r\n").await.ok()?;
    let (mut cwd, mut logged_in, mut rest) = ("/".to_string(), false, 0u64);
    let mut data: Option<TcpStream> = None;
    let mut rename_from: Option<PathBuf> = None;
    let mut buf = vec![0u8; 283];
    loop {
        let n = c.read(&mut buf).await.ok()?;
        // Like webMAN: one receive is one command, and one without a line end ends the session.
        let text = String::from_utf8_lossy(&buf[..n]).to_string();
        let (line, _) = text.split_once("\r\n")?;
        let (cmd, arg) = line.split_once(' ').unwrap_or((line, ""));
        let cmd = cmd.to_ascii_uppercase();
        if cmd != "PASS" {
            st.log.lock().unwrap().push(line.to_string());
        }
        if cmd == "QUIT" {
            c.write_all(b"221 BYE\r\n").await.ok()?;
            return None;
        }
        if !logged_in {
            let reply = match cmd.as_str() {
                "USER" => "331 OK",
                "PASS" if st.password.as_deref().is_none_or(|p| p == arg) => {
                    logged_in = true;
                    "230 OK"
                }
                "PASS" => "430 Invalid login",
                _ => "530 Not logged in",
            };
            c.write_all(&say(reply.into())).await.ok()?;
            continue;
        }
        let full = if arg.starts_with('/') { arg.to_string() } else { format!("{cwd}/{arg}") };
        let path = st.local(&full);
        let gone = format!("550 File Error \"{full}\"");
        let done = |ok: bool| if ok { "250 OK".to_string() } else { gone.clone() };
        let mut keep_data = false;
        let reply = match cmd.as_str() {
            "TYPE" => {
                keep_data = true;
                "200 TYPE OK".into()
            }
            "NOOP" => {
                keep_data = true;
                "200 NOOP".into()
            }
            "REST" => {
                rest = arg.parse().unwrap_or(0);
                keep_data = true;
                "350 REST command successful".into()
            }
            "PASV" => {
                rest = 0;
                let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.ok()?;
                let p = l.local_addr().ok()?.port();
                let r = format!("227 Entering Passive Mode (127,0,0,1,{},{})", p >> 8, p & 255);
                c.write_all(&say(r)).await.ok()?;
                data = Some(l.accept().await.ok()?.0);
                continue;
            }
            "CWD" => {
                let ok = path.is_dir();
                if ok {
                    cwd = full.clone();
                    keep_data = true;
                }
                done(ok)
            }
            "SIZE" => match fs::metadata(&path).await {
                Ok(m) => {
                    keep_data = true;
                    format!("213 {}", m.len())
                }
                Err(_) => gone,
            },
            "MKD" => match fs::create_dir(&path).await {
                Ok(()) => format!("257 \"{arg}\" OK"),
                Err(_) => gone,
            },
            "DELE" => done(fs::remove_file(&path).await.is_ok()),
            "RMD" => done(fs::remove_dir_all(&path).await.is_ok()),
            "RNFR" => {
                rename_from = path.exists().then_some(path);
                if rename_from.is_some() { "350 RNFR OK" } else { "550 RNFR Error" }.into()
            }
            "RNTO" => match rename_from.take() {
                Some(_) if st.faults.no_rename.load(SeqCst) && arg.contains(".ps3up") => gone,
                Some(from) if !path.exists() => done(fs::rename(from, &path).await.is_ok()),
                _ => gone,
            },
            "MLSD" => match data.as_mut() {
                Some(d) => {
                    c.write_all(b"150 OK\r\n").await.ok()?;
                    let out = listing(&st.local(&cwd), cwd.trim_matches('/').is_empty()).await;
                    d.write_all(out.as_bytes()).await.ok()?;
                    format!("226 [{cwd}] [CPU: 61C | RSX: 57C]")
                }
                None => "425 Error in data connection".into(),
            },
            "RETR" | "STOR" => match data.take() {
                None => "425 Error in data connection".into(),
                Some(d) => {
                    let _slot = st.slots.acquire().await.ok()?;
                    if cmd == "RETR" {
                        retrieve(&mut c, d, &path, rest, &gone).await?
                    } else {
                        store(&mut c, d, &path, rest, &st).await?
                    }
                }
            },
            _ => "500 Syntax error".into(),
        };
        c.write_all(&say(reply)).await.ok()?;
        if !keep_data {
            data = None;
            rest = 0;
        }
    }
}

async fn retrieve(
    c: &mut TcpStream,
    mut d: TcpStream,
    path: &Path,
    rest: u64,
    gone: &str,
) -> Option<String> {
    let Ok(mut f) = fs::File::open(path).await else { return Some(gone.into()) };
    f.seek(io::SeekFrom::Start(rest)).await.ok()?;
    c.write_all(b"150 OK\r\n").await.ok()?;
    Some(match tokio::io::copy(&mut f, &mut d).await {
        Ok(_) => "226 OK".into(),
        Err(_) => "451 Action aborted".into(),
    })
}

async fn store(
    c: &mut TcpStream,
    mut d: TcpStream,
    path: &Path,
    rest: u64,
    st: &State,
) -> Option<String> {
    let mut open = fs::OpenOptions::new();
    open.create(true);
    if rest > 0 {
        open.append(true)
    } else {
        open.write(true).truncate(true)
    };
    let Ok(mut f) = open.open(path).await else { return Some("451 Action aborted".into()) };
    c.write_all(b"150 OK\r\n").await.ok()?;
    let mut buf = vec![0u8; 64 * 1024];
    let mut got = 0i64;
    let faults = &st.faults;
    loop {
        let n = match d.read(&mut buf).await {
            Ok(n) => n,
            Err(_) => {
                let _ = fs::remove_file(path).await;
                return Some("451 Action aborted".into());
            }
        };
        if n == 0 {
            break;
        }
        if faults.full.load(SeqCst) {
            let _ = fs::remove_file(path).await;
            return Some("451 ERR, Device is full".into());
        }
        f.write_all(&buf[..n]).await.ok()?;
        got += n as i64;
        let doomed = st.doomed.lock().unwrap().take();
        if let Some(doomed) = doomed {
            let _ = fs::remove_file(doomed).await;
        }
        let delay = faults.upload_delay_ms.load(SeqCst);
        if delay > 0 {
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
        let cut = faults.cut_upload_after.load(SeqCst);
        if cut >= 0 && got >= cut {
            faults.cut_upload_after.store(-1, SeqCst);
            f.flush().await.ok()?;
            if !faults.cut_keeps_file.load(SeqCst) {
                let late = Duration::from_millis(faults.late_delete_ms.load(SeqCst));
                let path = path.to_path_buf();
                if faults.late_delete_in_next.load(SeqCst) {
                    *st.doomed.lock().unwrap() = Some(path);
                } else if late.is_zero() {
                    let _ = fs::remove_file(path).await;
                } else {
                    tokio::spawn(async move {
                        tokio::time::sleep(late).await;
                        let _ = fs::remove_file(path).await;
                    });
                }
            }
            return None;
        }
    }
    f.flush().await.ok()?;
    if faults.short_write.load(SeqCst) {
        let len = f.metadata().await.ok()?.len();
        f.set_len(len.saturating_sub(1)).await.ok()?;
    }
    Some("226 OK".into())
}

async fn listing(dir: &Path, root: bool) -> String {
    let mut out = String::new();
    if !root {
        out.push_str("type=cdir;sizd=0;modify=20260101000000;UNIX.mode=0777; .\r\n");
        out.push_str("type=pdir;sizd=0;modify=20260101000000;UNIX.mode=0777; ..\r\n");
    }
    let mut names = Vec::new();
    if let Ok(mut rd) = fs::read_dir(dir).await {
        while let Ok(Some(e)) = rd.next_entry().await {
            names.push(e);
        }
    }
    for e in names {
        let Ok(m) = e.metadata().await else { continue };
        let kind = if m.is_dir() { "type=dir;sizd" } else { "type=file;size" };
        let size = if root { 120_000_000_000 } else { m.len() };
        let when = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
        out.push_str(&format!(
            "{kind}={size};modify={};UNIX.mode=0777;UNIX.uid=root;UNIX.gid=root; {}\r\n",
            stamp(when.map_or(0, |d| d.as_secs())),
            e.file_name().to_string_lossy()
        ));
    }
    out
}

/// Seconds since 1970 as `YYYYMMDDHHMMSS` (days-to-date by Howard Hinnant's civil_from_days).
fn stamp(secs: u64) -> String {
    let (z, s) = (secs / 86400 + 719_468, secs % 86400);
    let doe = z % 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let y = yoe + z / 146_097 * 400 + u64::from(m <= 2);
    format!("{y:04}{m:02}{d:02}{:02}{:02}{:02}", s / 3600, s / 60 % 60, s % 60)
}

async fn web_client(mut c: TcpStream, st: Arc<State>) -> Option<()> {
    let mut buf = vec![0u8; 2048];
    let n = c.read(&mut buf).await.ok()?;
    let text = String::from_utf8_lossy(&buf[..n]).to_string();
    let target = decode(text.split(' ').nth(1)?);
    st.log.lock().unwrap().push(target.clone());
    let info: HashSet<(&str, &str)> = HashSet::from([
        ("0", "/dev_hdd0:  111.7 GB free"),
        ("9", "CPU: 61°C  RSX: 57°C  FAN: 38%   "),
        ("11", "Startup: 01:12:40"),
        ("13", "Runtime: 212d 04:10:09 • 1,204 ON • 1,201 OFF (3)"),
        ("15", " "),
        ("20", "Firmware: 4.93 PEX Cobra 8.5"),
        ("24", "webMAN MO: 1.47.50 [Full]"),
    ]);
    let (code, body) = if let Some(n) = target.strip_prefix("/popup.ps3=@info") {
        (200, info.iter().find(|(k, _)| *k == n).map_or("", |(_, v)| v).to_string())
    } else if let Some(path) = target.strip_prefix("/install_ps3") {
        if st.faults.in_game.load(SeqCst) {
            (400, "<h2>ERROR: install from XMB</h2>".into())
        } else if path.ends_with(".pkg") && st.local(path).is_file() {
            (200, format!("<h2>Installing <a>{path}</a><p>To: /dev_hdd0/game</h2>"))
        } else {
            (400, format!("<h2>ERROR: {path}</h2>"))
        }
    } else if ["/popup.ps3?", "/shutdown.ps3", "/restart.ps3"].iter().any(|p| target.starts_with(p))
    {
        (200, "<h2>OK</h2>".into())
    } else {
        (404, "<h2>404</h2>".into())
    };
    let head = format!("HTTP/1.1 {code} OK\r\nX-PS3-Info: [{target}]\r\nContent-Type: text/html;charset=UTF-8\r\nCache-Control: no-cache\r\n\r\n");
    c.write_all(format!("{head}{body}").as_bytes()).await.ok()
}

fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let (mut out, mut i) = (Vec::new(), 0);
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| s.get(i + 1..i + 3)).flatten();
        match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
            Some(v) => {
                out.push(v);
                i += 3;
            }
            None => {
                out.push(if b[i] == b'+' { b' ' } else { b[i] });
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    #[test]
    fn dates() {
        assert_eq!(super::stamp(0), "19700101000000");
        assert_eq!(super::stamp(1_709_210_096), "20240229123456");
    }
}
