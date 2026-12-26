//! Updates of games, from the server the PS3 itself asks. Nobody's account is needed: the list for a game is public. It
//! is asked for only when a person presses the button.
//!
//! The list comes over TLS. Its certificate is signed with SHA-1 by Sony's own root (the PS3 has it as CA05.cer), which
//! no TLS library accepts, so the signature is checked here against that root's key. The packages come over plain HTTP,
//! as for the PS3: each must have the size and the sum that the list says.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ring::signature::{UnparsedPublicKey, RSA_PKCS1_2048_8192_SHA1_FOR_LEGACY_USE_ONLY};
use serde::Serialize;
use sha1::{Digest, Sha1};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::rustls::client::danger::{
    HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier,
};
use tokio_rustls::rustls::crypto::{self, CryptoProvider};
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use tokio_rustls::rustls::{self, CertificateError, DigitallySignedStruct, SignatureScheme};
use tokio_rustls::TlsConnector;

use crate::builds::State;
use crate::log;

const HOST: &str = "a0.ww.np.dl.playstation.net";
/// The public key of "SCEI DNAS Root 05".
const ROOT: &[u8] = include_bytes!("sony-root-05.rsa");
const WAIT: Duration = Duration::from_secs(20);
const LARGEST_LIST: usize = 4 << 20;
/// A package ends with its own sum, which the one in the list leaves out.
const TAIL: u64 = 32;
const TRIES: usize = 5;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Update {
    pub version: String,
    pub size: u64,
    /// The system software it needs.
    pub needs: Option<String>,
    #[serde(skip)]
    pub url: String,
    #[serde(skip)]
    pub sha1: String,
}

/// `BLES01234`.
pub fn is_title_id(id: &str) -> bool {
    id.len() == 9
        && id.bytes().take(4).all(|b| b.is_ascii_uppercase())
        && id.bytes().skip(4).all(|b| b.is_ascii_digit())
}

/// The updates of a game that are newer than the version it has, oldest first: they build on each other.
pub async fn look(id: &str, has: Option<&str>) -> Result<Vec<Update>, String> {
    if !is_title_id(id) {
        return Err("Only games with an ID like BLES01234 have updates".into());
    }
    let list = get_list(id).await?;
    let has = has.unwrap_or("00.00");
    let mut all = parse(&list);
    all.retain(|u| u.version.as_str() > has);
    all.sort_by(|a, b| a.version.cmp(&b.version));
    Ok(all)
}

/// The value of an attribute in one tag.
fn attribute(tag: &str, name: &str) -> Option<String> {
    let start = tag.find(&format!(" {name}=\""))? + name.len() + 3;
    let text = &tag[start..];
    Some(text[..text.find('"')?].replace("&amp;", "&"))
}

fn parse(xml: &str) -> Vec<Update> {
    xml.split("<package ")
        .skip(1)
        .filter_map(|rest| {
            let tag = format!(" {}", rest.split('>').next()?);
            let update = Update {
                version: attribute(&tag, "version")?,
                size: attribute(&tag, "size")?.parse().ok()?,
                needs: attribute(&tag, "ps3_system_ver").map(|v| crate::games::system_version(&v)),
                url: attribute(&tag, "url")?,
                sha1: attribute(&tag, "sha1sum")?.to_ascii_lowercase(),
            };
            let good = update.sha1.len() == 40
                && update.sha1.bytes().all(|b| b.is_ascii_hexdigit())
                && update.size > TAIL
                && place(&update.url).is_ok();
            good.then_some(update)
        })
        .collect()
}

/// Host and path of a package's address. Only Sony's servers.
fn place(url: &str) -> Result<(&str, &str), String> {
    let wrong = || format!("This is not an address of an update: {url}");
    let rest = url.strip_prefix("http://").ok_or_else(wrong)?;
    let at = rest.find('/').ok_or_else(wrong)?;
    let (host, path) = rest.split_at(at);
    let plain = |s: &str| s.bytes().all(|b| b.is_ascii_graphic());
    let sony = host.ends_with(".playstation.net")
        && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    if sony && plain(path) {
        Ok((host, path))
    } else {
        Err(wrong())
    }
}

// ---- the list ------------------------------------------------------------------------------------

/// The content of the DER value at the start of `b`, and everything up to its end.
fn der(b: &[u8]) -> Option<(&[u8], &[u8])> {
    let first = usize::from(*b.get(1)?);
    let (head, length) = if first < 0x80 {
        (2, first)
    } else {
        let count = first & 0x7F;
        let bytes = b.get(2..2 + count).filter(|_| (1..=4).contains(&count))?;
        (2 + count, bytes.iter().fold(0, |n, b| n << 8 | usize::from(*b)))
    };
    let end = head.checked_add(length)?;
    Some((b.get(head..end)?, b.get(..end)?))
}

/// Whether the root signed this certificate.
fn signed_by_root(certificate: &[u8], root: &[u8]) -> bool {
    let signed = || {
        let (inside, _) = der(certificate)?;
        let (_, body) = der(inside)?;
        let (_, algorithm) = der(&inside[body.len()..])?;
        let (bits, _) = der(&inside[body.len() + algorithm.len()..])?;
        let signature = bits.strip_prefix(&[0])?; // no unused bits
        let key = UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA1_FOR_LEGACY_USE_ONLY, root);
        key.verify(body, signature).ok()
    };
    signed().is_some()
}

#[derive(Debug)]
struct Sony(Arc<CryptoProvider>);

impl ServerCertVerifier for Sony {
    fn verify_server_cert(
        &self,
        certificate: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let name = b".ww.np.dl.playstation.net";
        // In the signed part only.
        let signed = der(certificate).and_then(|(inside, _)| der(inside)).map(|(_, body)| body);
        let named = signed.is_some_and(|s| s.windows(name.len()).any(|w| w == name));
        if named && signed_by_root(certificate, ROOT) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(CertificateError::UnknownIssuer.into())
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let known = &self.0.signature_verification_algorithms;
        crypto::verify_tls12_signature(message, certificate, signature, known)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let known = &self.0.signature_verification_algorithms;
        crypto::verify_tls13_signature(message, certificate, signature, known)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

async fn get_list(id: &str) -> Result<String, String> {
    let no = |e: &dyn std::fmt::Display| format!("The server for updates does not answer: {e}");
    // Deprecated for lacking post-quantum key exchange; this server speaks TLS 1.2 only.
    #[allow(deprecated)]
    let provider = Arc::new(crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| no(&e))?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(Sony(provider)))
        .with_no_client_auth();
    let ask = async {
        let stream = TcpStream::connect((HOST, 443)).await?;
        let name = ServerName::try_from(HOST).map_err(std::io::Error::other)?;
        let mut stream = TlsConnector::from(Arc::new(config)).connect(name, stream).await?;
        let path = format!("/tpl/np/{id}/{id}-ver.xml");
        stream.write_all(request(HOST, &path, 0).as_bytes()).await?;
        let mut answer = Answer::read(stream).await?;
        let mut body = Vec::new();
        // The server may close without saying good-bye in TLS; the length tells whether all is there.
        let told = answer.left.is_some();
        loop {
            match answer.next().await {
                Ok(Some(part)) => body.extend_from_slice(part),
                Ok(None) => break,
                Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof && !told => break,
                Err(e) => return Err(e),
            }
            if body.len() > LARGEST_LIST {
                return Err(std::io::Error::other("the list is too long"));
            }
        }
        std::io::Result::Ok((answer.status, body))
    };
    let (status, body) =
        timeout(WAIT, ask).await.map_err(|_| no(&"it took too long"))?.map_err(|e| no(&e))?;
    match status {
        200 => Ok(String::from_utf8_lossy(&body).into_owned()),
        404 => Ok(String::new()), // no such game: no updates
        other => Err(no(&format!("it said {other}"))),
    }
}

// ---- a little HTTP -------------------------------------------------------------------------------

/// 1.0: then nothing comes in chunks.
fn request(host: &str, path: &str, from: u64) -> String {
    let range = if from > 0 { format!("Range: bytes={from}-\r\n") } else { String::new() };
    format!("GET {path} HTTP/1.0\r\nHost: {host}\r\n{range}Connection: close\r\n\r\n")
}

struct Answer<S> {
    stream: S,
    status: u16,
    /// What is still to come, when the server said it.
    left: Option<u64>,
    buffer: Vec<u8>,
    /// What came along with the head.
    rest: usize,
}

impl<S: AsyncRead + Unpin> Answer<S> {
    async fn read(mut stream: S) -> std::io::Result<Self> {
        let mut head = Vec::new();
        let end = loop {
            let mut part = [0; 4096];
            let n = stream.read(&mut part).await?;
            head.extend_from_slice(&part[..n]);
            if let Some(at) = head.windows(4).position(|w| w == b"\r\n\r\n") {
                break at + 4;
            }
            if n == 0 || head.len() > 64 * 1024 {
                return Err(std::io::Error::other("an answer that is not HTTP"));
            }
        };
        let text = String::from_utf8_lossy(&head[..end]).into_owned();
        let status = text.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        let left = text.lines().find_map(|l| {
            let (name, value) = l.split_once(':')?;
            name.eq_ignore_ascii_case("content-length").then(|| value.trim().parse().ok())?
        });
        let rest = head.len() - end;
        head.drain(..end);
        head.resize(rest.max(128 * 1024), 0);
        Ok(Self { stream, status, left, buffer: head, rest })
    }

    async fn next(&mut self) -> std::io::Result<Option<&[u8]>> {
        if self.left == Some(0) {
            return Ok(None);
        }
        let mut n = std::mem::take(&mut self.rest);
        if n == 0 {
            n = self.stream.read(&mut self.buffer).await?;
        }
        if let Some(left) = &mut self.left {
            if n == 0 {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            n = n.min(usize::try_from(*left).unwrap_or(usize::MAX));
            *left -= n as u64;
        }
        Ok((n > 0).then(|| &self.buffer[..n]))
    }
}

// ---- getting them --------------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct View {
    pub state: State,
    pub id: String,
    pub title: String,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub files_done: usize,
    pub files_total: usize,
    pub error: Option<String>,
}

struct Fetch {
    id: String,
    title: String,
    total: u64,
    files: usize,
    done: AtomicU64,
    files_done: AtomicUsize,
    stop: AtomicBool,
    end: Mutex<Option<Result<(), String>>>,
}

/// One game's updates at a time.
#[derive(Default)]
pub struct Updates(Mutex<Option<Arc<Fetch>>>);

const STOPPED: &str = "Stopped";

impl Updates {
    pub fn view(&self) -> Option<View> {
        let now = self.0.lock().unwrap();
        let f = now.as_ref()?;
        let (state, error) = match &*f.end.lock().unwrap() {
            None => (State::Running, None),
            Some(Ok(())) => (State::Done, None),
            Some(Err(why)) if why == STOPPED => (State::Stopped, None),
            Some(Err(why)) => (State::Failed, Some(why.clone())),
        };
        Some(View {
            state,
            id: f.id.clone(),
            title: f.title.clone(),
            bytes_done: f.done.load(Ordering::Relaxed),
            bytes_total: f.total,
            files_done: f.files_done.load(Ordering::Relaxed),
            files_total: f.files,
            error,
        })
    }

    /// Stops the one that runs; forgets one that ended.
    pub fn end(&self) {
        let mut now = self.0.lock().unwrap();
        if let Some(f) = &*now {
            f.stop.store(true, Ordering::Relaxed);
            if f.end.lock().unwrap().is_some() {
                *now = None;
            }
        }
    }

    /// Gets them into `folder`, one after the other. `ready` is told of each that is complete and right; when it
    /// answers no, the rest is left.
    pub fn start(
        &self,
        id: &str,
        title: &str,
        list: Vec<Update>,
        folder: PathBuf,
        ready: impl Fn(&Path) -> bool + Send + Sync + 'static,
    ) -> Result<(), String> {
        let mut now = self.0.lock().unwrap();
        if now.as_ref().is_some_and(|f| f.end.lock().unwrap().is_none()) {
            return Err(
                "Updates of another game are being fetched. Wait for them, or stop them".into()
            );
        }
        let total = list.iter().map(|u| u.size).sum();
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        if fs4::available_space(&folder).is_ok_and(|free| free < total) {
            return Err(format!("Not enough space in {}", folder.display()));
        }
        let fetch = Arc::new(Fetch {
            id: id.into(),
            title: title.into(),
            total,
            files: list.len(),
            done: AtomicU64::new(0),
            files_done: AtomicUsize::new(0),
            stop: AtomicBool::new(false),
            end: Mutex::new(None),
        });
        *now = Some(fetch.clone());
        tokio::spawn(async move {
            log::note(&format!("Fetches {} updates of {}", list.len(), fetch.id));
            let mut end = Ok(());
            for update in &list {
                match fetch_one(update, &folder, &fetch).await {
                    Ok(path) => {
                        fetch.files_done.fetch_add(1, Ordering::Relaxed);
                        if !ready(&path) {
                            end = Err(STOPPED.into());
                            break;
                        }
                    }
                    Err(why) => {
                        end = Err(why);
                        break;
                    }
                }
            }
            if let Err(why) = &end {
                log::note(&format!("The updates ended: {why}"));
            }
            *fetch.end.lock().unwrap() = Some(end);
        });
        Ok(())
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The sum the list has: of everything but the last 32 bytes.
struct Sum {
    hash: Sha1,
    left: u64,
}

impl Sum {
    fn new(size: u64) -> Self {
        Self { hash: Sha1::new(), left: size.saturating_sub(TAIL) }
    }

    fn add(&mut self, bytes: &[u8]) {
        let n = bytes.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        self.hash.update(&bytes[..n]);
        self.left -= n as u64;
    }
}

async fn is_right(path: &Path, update: &Update) -> bool {
    let read = async {
        let mut file = tokio::fs::File::open(path).await?;
        if file.metadata().await?.len() != update.size {
            return Ok(false);
        }
        let (mut sum, mut block) = (Sum::new(update.size), vec![0; 1 << 20]);
        loop {
            match file.read(&mut block).await? {
                0 => break,
                n => sum.add(&block[..n]),
            }
        }
        std::io::Result::Ok(hex(&sum.hash.finalize()) == update.sha1)
    };
    read.await.unwrap_or(false)
}

async fn fetch_one(update: &Update, folder: &Path, fetch: &Fetch) -> Result<PathBuf, String> {
    let (host, path) = place(&update.url)?;
    let name: String = path
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || "-_.".contains(*c))
        .collect();
    let to = folder.join(name.trim_start_matches('.'));
    if is_right(&to, update).await {
        fetch.done.fetch_add(update.size, Ordering::Relaxed);
        return Ok(to); // from last time
    }
    let part = to.with_extension("pkg.part");
    let io = |e: std::io::Error| format!("{}: {e}", part.display());
    let mut file = tokio::fs::File::create(&part).await.map_err(io)?;
    let (mut sum, mut have, mut tries) = (Sum::new(update.size), 0u64, 0);
    let result = loop {
        let before = have;
        let get = async {
            let begin = async {
                let mut stream = TcpStream::connect((host, 80)).await?;
                stream.write_all(request(host, path, have).as_bytes()).await?;
                Answer::read(stream).await
            };
            // A server that takes the connection and stays silent must not hold this for good.
            let mut answer = timeout(WAIT, begin).await??;
            if answer.status != if have > 0 { 206 } else { 200 } {
                return Err(std::io::Error::other(format!("the server said {}", answer.status)));
            }
            while let Some(bytes) = timeout(WAIT, answer.next()).await?? {
                if fetch.stop.load(Ordering::Relaxed) {
                    return Err(std::io::Error::other(STOPPED));
                }
                let n = bytes.len().min(usize::try_from(update.size - have).unwrap_or(usize::MAX));
                file.write_all(&bytes[..n]).await?;
                sum.add(&bytes[..n]);
                have += n as u64;
                fetch.done.fetch_add(n as u64, Ordering::Relaxed);
                if have == update.size {
                    break;
                }
            }
            std::io::Result::Ok(())
        };
        let ended = get.await;
        if fetch.stop.load(Ordering::Relaxed) {
            break Err(STOPPED.to_string());
        }
        if have == update.size {
            break Ok(());
        }
        // A break is normal over hours; give up only when nothing comes any more.
        tries = if have > before { 0 } else { tries + 1 };
        if tries >= TRIES {
            let why = ended.err().map_or("it ended too early".to_string(), |e| e.to_string());
            break Err(format!("The update {} did not arrive: {why}", update.version));
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    };
    let result = match result {
        Ok(()) => file.sync_all().await.map_err(io),
        Err(why) => Err(why),
    };
    drop(file);
    let right = result.is_ok() && hex(&sum.hash.finalize()) == update.sha1;
    if !right {
        let _ = std::fs::remove_file(&part);
        result?;
        return Err(format!("The update {} arrived damaged. Try again", update.version));
    }
    std::fs::rename(&part, &to).map_err(io)?;
    Ok(to)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIST: &str = r#"<?xml version='1.0' encoding='UTF-8'?><titlepatch status="alive" titleid="BLES00000"><tag name="T" popup="true"><package version="01.10" size="100" sha1sum="E1146c658f685d2151cf74741752ed67b9275e2a" url="http://b0.ww.np.dl.playstation.net/tppkg/np/a-PE.pkg" ps3_system_ver="04.6000"/><package version="01.02" size="50" sha1sum="1ce7bdb52790b0b7805bb7f9ceaf02316aa51386" url="http://b0.ww.np.dl.playstation.net/tppkg/np/b-PE.pkg" ps3_system_ver="02.4000"><paramsfo><TITLE>A > B</TITLE></paramsfo></package><package version="09.00" size="50" sha1sum="1ce7bdb52790b0b7805bb7f9ceaf02316aa51386" url="http://example.com/c.pkg"/></tag></titlepatch>"#;

    #[test]
    fn reads_the_list() {
        let all = parse(LIST);
        assert_eq!(all.len(), 2); // the third is not Sony's
        assert_eq!(
            (all[0].version.as_str(), all[0].size, all[0].needs.as_deref()),
            ("01.10", 100, Some("4.60"))
        );
        assert_eq!(all[0].sha1, "e1146c658f685d2151cf74741752ed67b9275e2a");
        assert!(parse("").is_empty() && parse("<package ").is_empty());
    }

    #[test]
    fn only_sonys_addresses() {
        assert!(place("http://b0.ww.np.dl.playstation.net/a.pkg").is_ok());
        for no in [
            "https://b0.ww.np.dl.playstation.net/a",
            "http://playstation.net.example.com/a",
            "http://x@evil/.playstation.net/a",
            "http://a.playstation.net",
            "http://b.playstation.net/a b",
            "http://b:80.playstation.net/a",
        ] {
            assert!(place(no).is_err(), "{no}");
        }
        assert!(
            is_title_id("BLES01234")
                && !is_title_id("../../x")
                && !is_title_id("BLES0123A")
                && !is_title_id("")
        );
    }

    #[test]
    fn a_certificate_somebody_else_made_is_refused() {
        for bad in [
            &[][..],
            &[0x30],
            &[0x30, 0x84, 0xFF, 0xFF, 0xFF, 0xFF],
            &[0x30, 0x03, 0x30, 0x01, 0x00],
            &[0u8; 200],
        ] {
            assert!(!signed_by_root(bad, ROOT));
        }
        // A real one of theirs, and the same with one bit changed.
        let theirs = include_bytes!("../tests/sony-server.der");
        assert!(signed_by_root(theirs, ROOT));
        for at in [40, 300, theirs.len() - 5] {
            let mut changed = theirs.to_vec();
            changed[at] ^= 1;
            assert!(!signed_by_root(&changed, ROOT), "{at}");
        }
    }

    #[tokio::test]
    async fn reads_answers() {
        let mut a =
            Answer::read(&b"HTTP/1.0 200 OK\r\nContent-length: 5\r\n\r\nhello and more"[..])
                .await
                .unwrap();
        assert_eq!((a.status, a.next().await.unwrap()), (200, Some(&b"hello"[..])));
        assert_eq!(a.next().await.unwrap(), None);
        let mut short =
            Answer::read(&b"HTTP/1.0 200 OK\r\nContent-Length: 50\r\n\r\nhel"[..]).await.unwrap();
        short.next().await.unwrap();
        assert!(short.next().await.is_err());
        assert!(Answer::read(&b"rubbish"[..]).await.is_err());
    }

    #[test]
    fn the_sum_leaves_the_end_out() {
        let bytes = [7u8; 100];
        let mut sum = Sum::new(100);
        for part in bytes.chunks(30) {
            sum.add(part);
        }
        assert_eq!(hex(&sum.hash.finalize()), hex(&Sha1::digest(&bytes[..68])));
    }

    /// `cargo test -- --ignored`: asks the real server.
    #[tokio::test]
    #[ignore]
    async fn the_real_server() {
        let all = look("BCES00065", None).await.unwrap();
        assert_eq!(all[0].version, "01.01");
        let dir = tempfile::tempdir().unwrap();
        let updates = Updates::default();
        updates.start("BCES00065", "x", all, dir.path().into(), |_| true).unwrap();
        while updates.view().unwrap().state == State::Running {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        let end = updates.view().unwrap();
        assert_eq!((end.state, end.files_done), (State::Done, 1), "{:?}", end.error);
    }
}
