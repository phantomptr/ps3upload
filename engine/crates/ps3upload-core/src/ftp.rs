//! A small FTP client for webMAN MOD's server. General FTP crates send commands in orders webMAN
//! does not accept, so this one follows its source (docs/WEBMAN.md):
//!
//! - `PASV` waits for the data connection before it reads another command, and forgets `REST`.
//!   The order is always PASV, connect, REST, STOR/RETR.
//! - An upload that ends early is still answered "226 OK": the caller must compare sizes.
//! - A command must arrive in one piece, so each is sent with a single write.

use std::io;
use std::net::SocketAddr;
use std::time::Duration;

use serde::Serialize;
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::TcpStream;
use tokio::time::timeout;

const CONNECT: Duration = Duration::from_secs(6);
/// webMAN waits up to 15 s for a free transfer slot (it has two) before it says no.
const REPLY: Duration = Duration::from_secs(25);
/// After the data ends the PS3 still writes out what it holds.
const FINISH: Duration = Duration::from_secs(90);
/// Looking at every file of a large folder.
const MEASURE: Duration = Duration::from_secs(3 * 60);
/// Deleting a folder deletes everything in it before the answer comes.
const DELETE: Duration = Duration::from_secs(15 * 60);
/// No byte moved for this long: the connection is gone.
pub const STALL: Duration = Duration::from_secs(30);
const MAX_LINE: usize = 4096;
const MAX_LISTING: u64 = 64 * 1024 * 1024;

#[derive(Debug, Error)]
pub enum FtpError {
    #[error("The connection to the PS3 broke: {0}")]
    Io(#[from] io::Error),
    #[error("The PS3 did not answer in time")]
    Timeout,
    #[error("The PS3 closed the connection")]
    Closed,
    #[error("The PS3 did not accept the FTP password")]
    Login,
    #[error(
        "The PS3 is on, but PS3Upload does not run on it. Open PS3Upload there, in the Game column"
    )]
    NotRunning,
    #[error("The PS3 answered: {text}")]
    Reply { code: u16, text: String },
    #[error("The PS3 sent an answer PS3Upload does not understand: {0}")]
    Protocol(String),
}

impl FtpError {
    /// Worth trying again on a new connection? A plain "no" from the PS3 is not.
    pub fn is_connection(&self) -> bool {
        match self {
            FtpError::Io(_) | FtpError::Timeout | FtpError::Closed | FtpError::NotRunning => true,
            // 421: no free transfer slot or socket. 425: no data connection. 426: it broke.
            FtpError::Reply { code, .. } => matches!(code, 421 | 425 | 426),
            _ => false,
        }
    }
}

pub type Result<T> = std::result::Result<T, FtpError>;

#[derive(Debug, Clone)]
pub struct Reply {
    pub code: u16,
    pub text: String,
}

impl Reply {
    fn ok(self, codes: &[u16]) -> Result<Reply> {
        if codes.contains(&self.code) {
            Ok(self)
        } else {
            Err(FtpError::Reply { code: self.code, text: self.text })
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub dir: bool,
    /// Bytes; for a drive in the root folder, its free space.
    pub size: u64,
    /// `YYYYMMDDHHMMSS`, the PS3's clock.
    pub modified: String,
}

#[derive(Debug, Clone)]
pub struct Listing {
    pub entries: Vec<Entry>,
    /// webMAN ends a listing with the temperatures: `[/] [CPU: 52C | RSX: 55C]`.
    pub footer: String,
}

impl Listing {
    /// False when our helper says that it could not read all of the folder.
    pub fn whole(&self) -> bool {
        self.footer.trim() != "part"
    }
}

pub struct Ftp {
    reader: BufReader<OwnedReadHalf>,
    writer: OwnedWriteHalf,
    peer: SocketAddr,
    pub banner: String,
}

impl Ftp {
    pub async fn connect(addr: SocketAddr, password: Option<&str>) -> Result<Ftp> {
        let mut ftp = Self::open(addr, CONNECT).await?;
        ftp.command("USER ps3upload").await?.ok(&[331, 230])?;
        let pass = ftp.command(&format!("PASS {}", password.unwrap_or("ps3upload"))).await?;
        if pass.code == 430 || pass.code == 530 {
            return Err(FtpError::Login);
        }
        pass.ok(&[230])?;
        ftp.command("TYPE I").await?.ok(&[200])?;
        Ok(ftp)
    }

    /// Connects and reads the greeting, without logging in.
    pub async fn open(addr: SocketAddr, wait: Duration) -> Result<Ftp> {
        let stream =
            timeout(wait, TcpStream::connect(addr)).await.map_err(|_| FtpError::Timeout)??;
        stream.set_nodelay(true)?;
        let (read, writer) = stream.into_split();
        let mut ftp =
            Ftp { reader: BufReader::new(read), writer, peer: addr, banner: String::new() };
        ftp.banner = ftp.reply(wait.max(Duration::from_secs(3))).await?.ok(&[220])?.text;
        Ok(ftp)
    }

    /// The version of our own helper, when this is it and not another FTP server.
    pub fn helper(&self) -> Option<&str> {
        self.banner.strip_prefix("PS3Upload helper ").map(str::trim)
    }

    /// Our helper adds up what is on the PS3, copies there and measures folders since 0.0.8.
    pub fn can_sum(&self) -> bool {
        self.is_since(8)
    }

    /// Since 0.0.11 it starts and closes games, loads disc images and sends parts of files.
    pub fn can_play(&self) -> bool {
        self.is_since(11)
    }

    fn is_since(&self, version: u32) -> bool {
        let text = self.helper().unwrap_or_default();
        let numbers: Vec<u32> = text.split('.').filter_map(|n| n.parse().ok()).collect();
        numbers.len() == 3 && numbers >= vec![0, 0, version]
    }

    /// The sum ([`sum`]) of a part of a file, as the PS3 reads it from its drive.
    pub async fn sum(&mut self, path: &str, from: u64, length: u64) -> Result<u64> {
        let text = self.ask_within(&format!("XSUM {from} {length} {path}"), FINISH).await?;
        u64::from_str_radix(text.trim(), 16).map_err(|_| FtpError::Protocol(text))
    }

    /// Bytes, files and folders in a folder; false when the PS3 could not look into all of it.
    pub async fn measure(&mut self, path: &str) -> Result<(u64, u64, u64, bool)> {
        let text = self.ask_within(&format!("XSIZE {path}"), MEASURE).await?;
        let mut words = text.split(' ');
        let mut next = || words.next()?.parse().ok();
        match (next(), next(), next()) {
            (Some(b), Some(f), Some(d)) => Ok((b, f, d, words.next() == Some("whole"))),
            _ => Err(FtpError::Protocol(text)),
        }
    }

    /// What [`Ftp::copy`] copies; its size.
    pub async fn copy_from(&mut self, path: &str) -> Result<u64> {
        let text = self.ask(&format!("XFROM {path}")).await?;
        text.trim().parse().map_err(|_| FtpError::Protocol(text))
    }

    /// Copies a piece of it on the PS3 to the same place in `to`, which ends there. Its length and its sum.
    pub async fn copy(&mut self, to: &str, at: u64, length: u64) -> Result<(u64, u64)> {
        let text = self.ask_within(&format!("XCOPY {at} {length} {to}"), FINISH).await?;
        let read = || {
            let (n, sum) = text.split_once(" sum=")?;
            Some((n.parse().ok()?, u64::from_str_radix(sum.trim(), 16).ok()?))
        };
        read().ok_or_else(|| FtpError::Protocol(text.clone()))
    }

    async fn ask_within(&mut self, line: &str, wait: Duration) -> Result<String> {
        self.send(line).await?;
        self.reply(wait).await?.ok(&[200]).map(|r| r.text)
    }

    /// One of the helper's own commands. Answers its line.
    pub async fn ask(&mut self, line: &str) -> Result<String> {
        self.command(line).await?.ok(&[200, 211, 221]).map(|r| r.text)
    }

    async fn command(&mut self, line: &str) -> Result<Reply> {
        self.send(line).await?;
        self.reply(REPLY).await
    }

    async fn send(&mut self, line: &str) -> Result<()> {
        // Paths are checked long before; this keeps a missed one from becoming a second command.
        if line.contains(['\r', '\n', '\0']) {
            return Err(FtpError::Protocol("a command with a line break".into()));
        }
        timeout(REPLY, self.writer.write_all(format!("{line}\r\n").as_bytes()))
            .await
            .map_err(|_| FtpError::Timeout)??;
        Ok(())
    }

    async fn line(&mut self) -> Result<String> {
        let mut line = Vec::new();
        let n = (&mut self.reader).take(MAX_LINE as u64).read_until(b'\n', &mut line).await?;
        if n == 0 {
            return Err(FtpError::Closed);
        }
        Ok(String::from_utf8_lossy(&line).trim_end().to_string())
    }

    async fn reply(&mut self, wait: Duration) -> Result<Reply> {
        timeout(wait, async {
            let first = self.line().await?;
            let code: u16 = first
                .get(..3)
                .and_then(|c| c.parse().ok())
                .ok_or_else(|| FtpError::Protocol(first.clone()))?;
            if first.as_bytes().get(3) == Some(&b'-') {
                let end = format!("{code} ");
                while !self.line().await?.starts_with(&end) {}
            }
            Ok(Reply { code, text: first.get(4..).unwrap_or("").to_string() })
        })
        .await
        .map_err(|_| FtpError::Timeout)?
    }

    async fn passive(&mut self) -> Result<TcpStream> {
        let reply = self.command("PASV").await?.ok(&[227])?;
        let port = passive_port(&reply.text).ok_or(FtpError::Protocol(reply.text))?;
        // The address in the reply is ignored: the data goes where the commands go.
        let to = SocketAddr::new(self.peer.ip(), port);
        let data =
            timeout(CONNECT, TcpStream::connect(to)).await.map_err(|_| FtpError::Timeout)??;
        data.set_nodelay(true)?;
        Ok(data)
    }

    pub async fn quit(mut self) {
        let _ = self.send("QUIT").await;
        let _ = self.reply(Duration::from_secs(2)).await;
    }

    pub async fn is_dir(&mut self, path: &str) -> Result<bool> {
        let reply = self.command(&format!("CWD {path}")).await?;
        match reply.code {
            250 => Ok(true),
            550 => Ok(false),
            _ => reply.ok(&[250]).map(|_| true),
        }
    }

    /// Lists a folder. `None` when it does not exist: asked for a missing folder by name, webMAN
    /// would list the current one instead, so the folder is entered first.
    pub async fn list(&mut self, path: &str) -> Result<Option<Listing>> {
        if !self.is_dir(path).await? {
            return Ok(None);
        }
        let data = self.passive().await?;
        self.command("MLSD").await?.ok(&[150, 125])?;
        let mut raw = Vec::new();
        let mut data = data.take(MAX_LISTING);
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = timeout(STALL, data.read(&mut buf)).await.map_err(|_| FtpError::Timeout)??;
            if n == 0 {
                break;
            }
            raw.extend_from_slice(&buf[..n]);
            // The PS3 closes the data connection only after its final reply; but it sends that
            // reply first, so waiting for the end here is safe.
        }
        let done = self.reply(FINISH).await?.ok(&[226, 250])?;
        let entries = String::from_utf8_lossy(&raw).lines().filter_map(parse_mlsd).collect();
        Ok(Some(Listing { entries, footer: done.text }))
    }

    /// The size of a file, or `None` when there is no such file.
    pub async fn size(&mut self, path: &str) -> Result<Option<u64>> {
        let reply = self.command(&format!("SIZE {path}")).await?;
        if reply.code == 550 {
            return Ok(None);
        }
        let reply = reply.ok(&[213])?;
        reply.text.trim().parse().map(Some).map_err(|_| FtpError::Protocol(reply.text))
    }

    /// Makes one folder; fine when it is there already.
    pub async fn make_dir(&mut self, path: &str) -> Result<()> {
        let reply = self.command(&format!("MKD {path}")).await?;
        if reply.code == 550 && self.is_dir(path).await? {
            return Ok(());
        }
        reply.ok(&[257, 250]).map(|_| ())
    }

    pub async fn delete_file(&mut self, path: &str) -> Result<()> {
        self.command(&format!("DELE {path}")).await?.ok(&[250]).map(|_| ())
    }

    /// Deletes a folder AND everything in it: that is what webMAN's RMD does.
    pub async fn delete_dir(&mut self, path: &str) -> Result<()> {
        self.send(&format!("RMD {path}")).await?;
        self.reply(DELETE).await?.ok(&[250]).map(|_| ())
    }

    pub async fn rename(&mut self, from: &str, to: &str) -> Result<()> {
        self.command(&format!("RNFR {from}")).await?.ok(&[350])?;
        self.command(&format!("RNTO {to}")).await?.ok(&[250]).map(|_| ())
    }

    /// Opens `path` for writing from `offset` (0 starts it over). `offset` must be the file's
    /// size: webMAN opens it for appending.
    pub async fn store(&mut self, path: &str, offset: u64) -> Result<Upload<'_>> {
        let data = self.transfer("STOR", path, offset).await?;
        Ok(Upload { ftp: self, data })
    }

    pub async fn retrieve(&mut self, path: &str, offset: u64) -> Result<Download<'_>> {
        let data = self.transfer("RETR", path, offset).await?;
        Ok(Download { ftp: self, data })
    }

    /// `length` bytes of a file from `offset` on, or what there is of them. Only our helper can do that.
    pub async fn part(&mut self, path: &str, offset: u64, length: usize) -> Result<Vec<u8>> {
        let mut all = Vec::with_capacity(length);
        if length == 0 {
            return Ok(all);
        }
        self.command(&format!("XPART {length}")).await?.ok(&[200])?;
        let mut down = self.retrieve(path, offset).await?;
        let mut block = vec![0u8; 64 * 1024];
        loop {
            match down.read(&mut block).await? {
                0 => break,
                n => all.extend_from_slice(&block[..n]),
            }
        }
        down.finish().await?;
        all.truncate(length);
        Ok(all)
    }

    /// Like [`Ftp::ask`], for what may take the PS3 a while: starting a game, looking at a disc.
    pub async fn ask_slowly(&mut self, line: &str) -> Result<String> {
        self.ask_within(line, FINISH).await
    }

    async fn transfer(&mut self, verb: &str, path: &str, offset: u64) -> Result<TcpStream> {
        let data = self.passive().await?;
        if offset > 0 {
            self.command(&format!("REST {offset}")).await?.ok(&[350])?;
        }
        self.command(&format!("{verb} {path}")).await?.ok(&[150, 125])?;
        Ok(data)
    }
}

pub struct Upload<'a> {
    ftp: &'a mut Ftp,
    data: TcpStream,
}

impl Upload<'_> {
    pub async fn write(&mut self, bytes: &[u8]) -> Result<()> {
        timeout(STALL, self.data.write_all(bytes)).await.map_err(|_| FtpError::Timeout)??;
        Ok(())
    }

    /// Ends the upload cleanly, complete or not: the PS3 keeps what it has. (When the connection
    /// breaks instead, webMAN deletes the file.) Our helper says the sum of what it wrote.
    pub async fn finish(mut self) -> Result<Option<u64>> {
        timeout(STALL, self.data.shutdown()).await.map_err(|_| FtpError::Timeout)??;
        let reply = self.ftp.reply(FINISH).await?.ok(&[226, 250])?;
        let sum = reply.text.split_once("sum=").map(|(_, sum)| sum.trim());
        Ok(sum.and_then(|s| u64::from_str_radix(s, 16).ok()))
    }

    /// Why a write failed, if the PS3 said so before the data connection closed ("Device is full").
    pub async fn failure(self, error: FtpError) -> FtpError {
        drop(self.data);
        match self.ftp.reply(Duration::from_secs(5)).await {
            // Its plain "Action aborted" only says that the connection broke.
            Ok(reply) if reply.code >= 400 && !reply.text.contains("aborted") => {
                FtpError::Reply { code: reply.code, text: reply.text }
            }
            _ => error,
        }
    }
}

pub struct Download<'a> {
    ftp: &'a mut Ftp,
    data: TcpStream,
}

impl Download<'_> {
    /// Reads the next bytes; 0 at the end.
    pub async fn read(&mut self, buf: &mut [u8]) -> Result<usize> {
        Ok(timeout(STALL, self.data.read(buf)).await.map_err(|_| FtpError::Timeout)??)
    }

    pub async fn finish(self) -> Result<()> {
        drop(self.data);
        self.ftp.reply(FINISH).await?.ok(&[226, 250]).map(|_| ())
    }
}

fn passive_port(text: &str) -> Option<u16> {
    let inner = text.split_once('(')?.1.split_once(')')?.0;
    let n: Vec<u8> = inner.split(',').map(|p| p.trim().parse().ok()).collect::<Option<_>>()?;
    (n.len() == 6).then(|| u16::from(n[4]) << 8 | u16::from(n[5]))
}

/// `type=file;size=12;modify=20260101000000;UNIX.mode=0777;...; name with spaces`
fn parse_mlsd(line: &str) -> Option<Entry> {
    let (facts, name) = line.trim_end_matches('\r').split_once("; ")?;
    let mut entry = Entry { name: name.to_string(), dir: false, size: 0, modified: String::new() };
    for fact in facts.split(';') {
        let (key, value) = fact.split_once('=')?;
        match key.trim() {
            "type" => match value {
                "dir" => entry.dir = true,
                "file" => {}
                _ => return None, // "cdir" and "pdir": this folder and its parent
            },
            "size" | "sizd" => entry.size = value.parse().unwrap_or(0),
            "modify" => entry.modified = value.to_string(),
            _ => {}
        }
    }
    let plain = !name.is_empty() && name != "." && name != ".." && !name.contains('/');
    plain.then_some(entry)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_listing_lines() {
        let e = parse_mlsd("type=file;size=4294967296;modify=20261224021500;UNIX.mode=0777;UNIX.uid=root;UNIX.gid=root; My Game; v1.iso\r").unwrap();
        assert_eq!((e.name.as_str(), e.dir, e.size), ("My Game; v1.iso", false, 4294967296));
        assert!(parse_mlsd("type=dir;sizd=0;modify=2026; game").unwrap().dir);
        assert!(parse_mlsd("type=cdir;sizd=0;modify=2026; .").is_none());
        assert!(parse_mlsd("type=dir;sizd=0;modify=2026; ../x").is_none());
        assert!(parse_mlsd("rubbish").is_none());
    }

    #[test]
    fn reads_passive_port() {
        assert_eq!(passive_port("Entering Passive Mode (10,0,0,5,200,10)"), Some(51210));
        assert_eq!(passive_port("Entering Passive Mode (10,0,0,5,200)"), None);
        assert_eq!(passive_port("(1,2,3,4,999,1)"), None);
    }
}
