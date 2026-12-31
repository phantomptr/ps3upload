//! A little HTTP: gets one file from an address, follows where it leads, and can go on where it stopped.

use std::io;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_rustls::rustls::{self, crypto};
use tokio_rustls::TlsConnector;

pub const WAIT: Duration = Duration::from_secs(20);
const REDIRECTS: usize = 6;

fn odd(why: impl Into<String>) -> io::Error {
    io::Error::other(why.into())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Url {
    pub tls: bool,
    pub host: String,
    pub port: u16,
    /// With what comes after `?`.
    pub path: String,
    /// `name:password`, as some NAS want it.
    login: Option<String>,
}

fn unescape(text: &str) -> String {
    let b = text.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |at: usize| b.get(at).and_then(|c| (*c as char).to_digit(16));
        match (b[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                i += 3;
            }
            _ => {
                out.push(b[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Spaces and letters that an address cannot have as they are.
fn escape(path: &str) -> String {
    path.bytes()
        .map(|b| match b {
            0x21..=0x7E if b != b'"' && b != b'<' && b != b'>' => (b as char).to_string(),
            b => format!("%{b:02X}"),
        })
        .collect()
}

fn base64(data: &[u8]) -> String {
    const LETTERS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for part in data.chunks(3) {
        let n = part.iter().fold(0u32, |n, b| n << 8 | u32::from(*b)) << (8 * (3 - part.len()));
        for i in 0..4 {
            let letter = LETTERS[(n >> (18 - 6 * i) & 63) as usize] as char;
            out.push(if i <= part.len() { letter } else { '=' });
        }
    }
    out
}

impl Url {
    pub fn parse(text: &str) -> Result<Self, String> {
        let wrong = || {
            "This is not a link PS3Upload can use: it starts with http:// or https://".to_string()
        };
        let text = text.trim().split('#').next().unwrap_or_default();
        let (scheme, rest) = text.split_once("://").ok_or_else(wrong)?;
        let tls = match scheme.to_ascii_lowercase().as_str() {
            "https" => true,
            "http" => false,
            _ => return Err(wrong()),
        };
        let at = rest.find(['/', '?']).unwrap_or(rest.len());
        let (place, path) = rest.split_at(at);
        let (login, place) = match place.rsplit_once('@') {
            Some((login, place)) => (Some(unescape(login)), place),
            None => (None, place),
        };
        // [::1]:80
        let (host, port) = match place.rsplit_once(':') {
            Some((host, port)) if !port.contains(']') => (host, port.parse().map_err(|_| wrong())?),
            _ => (place, if tls { 443 } else { 80 }),
        };
        let plain = |b: u8| b.is_ascii_alphanumeric() || b"-._:[]".contains(&b);
        if host.is_empty() || !host.bytes().all(plain) {
            return Err(wrong());
        }
        let path = if path.starts_with('/') { path.to_string() } else { format!("/{path}") };
        Ok(Self { tls, host: host.into(), port, path: escape(&path), login })
    }

    /// Where a "go there instead" leads.
    fn follow(&self, to: &str) -> Result<Self, String> {
        let next = if to.contains("://") {
            Self::parse(to)?
        } else if let Some(rest) = to.strip_prefix("//") {
            Self::parse(&format!("{}://{rest}", if self.tls { "https" } else { "http" }))?
        } else if to.starts_with('/') {
            Self { path: escape(to), ..self.clone() }
        } else {
            let folder = self.path.split('?').next().unwrap_or("/");
            let folder = &folder[..folder.rfind('/').map_or(0, |at| at + 1)];
            Self { path: escape(&format!("{folder}{to}")), ..self.clone() }
        };
        if self.tls && !next.tls {
            return Err("This link leads from a safe address (https) to one that is not".into());
        }
        // A name and password are for the server they were given for.
        let same = (&next.host, next.port, next.tls) == (&self.host, self.port, self.tls);
        Ok(Self { login: if same { self.login.clone() } else { next.login.clone() }, ..next })
    }

    /// `same`: what the server called the file when the first part came; another one starts at its beginning.
    fn request(&self, from: u64, same: Option<&str>) -> String {
        let usual = self.port == if self.tls { 443 } else { 80 };
        let port = if usual { String::new() } else { format!(":{}", self.port) };
        let range = match (from, same) {
            (0, _) => String::new(),
            (_, Some(same)) => format!("Range: bytes={from}-\r\nIf-Range: {same}\r\n"),
            (_, None) => format!("Range: bytes={from}-\r\n"),
        };
        format!(
            "GET {} HTTP/1.1\r\nHost: {}{port}\r\nUser-Agent: PS3Upload\r\nAccept: */*\r\n{range}{}Connection: close\r\n\r\n",
            self.path,
            self.host,
            self.login_line()
        )
    }

    fn login_line(&self) -> String {
        let login = self.login.as_ref();
        login.map_or_else(String::new, |l| {
            format!("Authorization: Basic {}\r\n", base64(l.as_bytes()))
        })
    }

    /// The name of the file at its end.
    fn name(&self) -> Option<String> {
        let path = self.path.split('?').next()?;
        usable(&unescape(path.rsplit('/').next()?))
    }
}

/// A file's name that every system takes.
fn usable(name: &str) -> Option<String> {
    let name = name.rsplit(['/', '\\']).next()?;
    let fits = |c: char| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c };
    let name: String = name.chars().map(fits).collect();
    let name = name.trim().trim_start_matches('.').trim_end_matches('.').to_string();
    (!name.is_empty() && name.len() <= 200).then_some(name)
}

pub struct Answer<S> {
    stream: S,
    pub status: u16,
    headers: Vec<(String, String)>,
    /// What is still to come (of this chunk), when the server said it.
    pub left: Option<u64>,
    chunked: bool,
    buffer: Vec<u8>,
    /// What was read and not handed out yet: from here to there.
    at: usize,
    end: usize,
}

impl<S: AsyncRead + Unpin> Answer<S> {
    pub async fn read(mut stream: S) -> io::Result<Self> {
        let mut head = Vec::new();
        let body = loop {
            let mut part = [0; 4096];
            let n = stream.read(&mut part).await?;
            head.extend_from_slice(&part[..n]);
            if let Some(at) = head.windows(4).position(|w| w == b"\r\n\r\n") {
                break at + 4;
            }
            if n == 0 || head.len() > 64 * 1024 {
                return Err(odd("an answer that is not HTTP"));
            }
        };
        let text = String::from_utf8_lossy(&head[..body]).into_owned();
        let status = text.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        let headers: Vec<(String, String)> = text
            .lines()
            .skip(1)
            .filter_map(|l| l.split_once(':'))
            .map(|(name, value)| (name.to_ascii_lowercase(), value.trim().to_string()))
            .collect();
        let end = head.len();
        head.resize(end.max(128 * 1024), 0);
        let mut answer = Self {
            stream,
            status,
            headers,
            left: None,
            chunked: false,
            buffer: head,
            at: body,
            end,
        };
        answer.chunked = answer
            .header("transfer-encoding")
            .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));
        answer.left = match answer.chunked {
            true => Some(0),
            false => answer.header("content-length").and_then(|v| v.parse().ok()),
        };
        Ok(answer)
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }

    /// What tells this file from another one at the same address: its strong mark, or its date.
    pub fn same(&self) -> Option<String> {
        let mark = self.header("etag").filter(|e| !e.starts_with("W/"));
        mark.or_else(|| self.header("last-modified")).map(String::from)
    }

    /// Where the bytes of a 206 start, and how large the whole file is.
    pub fn range(&self) -> Option<(u64, Option<u64>)> {
        let (range, whole) =
            self.header("content-range")?.strip_prefix("bytes ")?.split_once('/')?;
        Some((range.split('-').next()?.trim().parse().ok()?, whole.trim().parse().ok()))
    }

    /// Reads more behind what is there. False: the server has closed.
    async fn fill(&mut self) -> io::Result<bool> {
        if self.at == self.end {
            (self.at, self.end) = (0, 0);
        } else if self.end == self.buffer.len() {
            self.buffer.copy_within(self.at..self.end, 0);
            (self.at, self.end) = (0, self.end - self.at);
        }
        let n = self.stream.read(&mut self.buffer[self.end..]).await?;
        self.end += n;
        Ok(n > 0)
    }

    /// The size of the next chunk; the line before the first one is missing, before the others it is empty.
    async fn next_chunk(&mut self) -> io::Result<u64> {
        loop {
            let waiting = &self.buffer[self.at..self.end];
            if let Some(length) = waiting.windows(2).position(|w| w == b"\r\n") {
                let line = String::from_utf8_lossy(&waiting[..length]).into_owned();
                self.at += length + 2;
                if line.is_empty() {
                    continue;
                }
                let size = line.split(';').next().unwrap_or_default().trim();
                return u64::from_str_radix(size, 16).map_err(|_| odd("a wrong chunk"));
            }
            if waiting.len() > 4096 {
                return Err(odd("a wrong chunk"));
            }
            if !self.fill().await? {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
        }
    }

    /// The next bytes of the file; `None` at its end.
    pub async fn next(&mut self) -> io::Result<Option<&[u8]>> {
        if self.left == Some(0) {
            if !self.chunked {
                return Ok(None);
            }
            let size = self.next_chunk().await?;
            if size == 0 {
                self.chunked = false;
                return Ok(None);
            }
            self.left = Some(size);
        }
        if self.at == self.end && !self.fill().await? {
            return match self.left {
                Some(_) => Err(io::ErrorKind::UnexpectedEof.into()),
                None => Ok(None),
            };
        }
        let mut n = self.end - self.at;
        if let Some(left) = &mut self.left {
            n = n.min(usize::try_from(*left).unwrap_or(usize::MAX));
            *left -= n as u64;
        }
        self.at += n;
        Ok(Some(&self.buffer[self.at - n..self.at]))
    }

    /// The name the server gives the file: `attachment; filename="a.pkg"`.
    fn name(&self) -> Option<String> {
        let text = self.header("content-disposition")?;
        let after = |key: &str| {
            let at = text.to_ascii_lowercase().find(key)? + key.len();
            let rest = &text.get(at..)?;
            Some(match rest.strip_prefix('"') {
                Some(quoted) => quoted.split('"').next()?.to_string(),
                None => rest.split(';').next()?.trim().to_string(),
            })
        };
        let long = after("filename*=").and_then(|v| Some(unescape(v.splitn(3, '\'').nth(2)?)));
        usable(&long.or_else(|| after("filename="))?)
    }
}

pub type Body = Box<dyn AsyncRead + Send + Unpin>;

/// A file at an address.
pub struct Found {
    /// Where it was in the end.
    pub url: Url,
    pub name: String,
    pub answer: Answer<Body>,
}

async fn connect(url: &Url, from: u64, same: Option<&str>) -> io::Result<Answer<Body>> {
    ask(url, &url.request(from, same)).await
}

/// Sends a little JSON somewhere. No redirects: it is for who was named.
pub async fn post(url: &Url, json: &str) -> Result<(), String> {
    let usual = url.port == if url.tls { 443 } else { 80 };
    let port = if usual { String::new() } else { format!(":{}", url.port) };
    let request = format!(
        "POST {} HTTP/1.1\r\nHost: {}{port}\r\nUser-Agent: PS3Upload\r\n{}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
        url.path,
        url.host,
        url.login_line(),
        json.len()
    );
    let answer = timeout(WAIT, ask(url, &request))
        .await
        .map_err(|_| format!("{} does not answer", url.host))?
        .map_err(|e| format!("{} cannot be reached: {e}", url.host))?;
    match answer.status {
        200..=299 => Ok(()),
        other => Err(format!("{} answered {other}", url.host)),
    }
}

async fn ask(url: &Url, request: &str) -> io::Result<Answer<Body>> {
    let host = url.host.trim_matches(['[', ']']);
    let mut stream = TcpStream::connect((host, url.port)).await?;
    if !url.tls {
        stream.write_all(request.as_bytes()).await?;
        return Answer::read(Box::new(stream) as Body).await;
    }
    let roots: rustls::RootCertStore = webpki_roots::TLS_SERVER_ROOTS.iter().cloned().collect();
    // As in updates.rs: the default of this library, without what only the newest servers know.
    #[allow(deprecated)]
    let provider = Arc::new(crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(io::Error::other)?
        .with_root_certificates(roots)
        .with_no_client_auth();
    let name = ServerName::try_from(host.to_string()).map_err(io::Error::other)?;
    let mut stream = TlsConnector::from(Arc::new(config)).connect(name, stream).await?;
    stream.write_all(request.as_bytes()).await?;
    Answer::read(Box::new(stream) as Body).await
}

/// Asks for the file, from a place in it on. A server that cannot do that, or that has another file there now (`same`),
/// starts over: look at the status.
pub async fn get(url: &Url, from: u64, same: Option<&str>) -> Result<Found, String> {
    let mut url = url.clone();
    for _ in 0..REDIRECTS {
        let asked = timeout(WAIT, connect(&url, from, same)).await;
        let answer = asked
            .map_err(|_| format!("{} does not answer", url.host))?
            .map_err(|e| format!("{} cannot be reached: {e}", url.host))?;
        match answer.status {
            200 | 206 => {
                let name = answer.name().or_else(|| url.name());
                let name = name.unwrap_or_else(|| "download".into());
                return Ok(Found { url, name, answer });
            }
            301 | 302 | 303 | 307 | 308 => {
                let to = answer.header("location").ok_or("The link leads nowhere")?;
                url = url.follow(to)?;
            }
            401 | 403 => return Err(format!("{} does not give this file to everybody", url.host)),
            404 | 410 => return Err("There is nothing at this link any more".into()),
            other => return Err(format!("{} answered {other}", url.host)),
        }
    }
    Err("This link leads in circles".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn reads_links() {
        let u = Url::parse(" https://me:a%40b@nas.local:8443/My Games/a%20b.pkg?x=1#top ").unwrap();
        assert_eq!((u.tls, u.host.as_str(), u.port), (true, "nas.local", 8443));
        assert_eq!(u.path, "/My%20Games/a%20b.pkg?x=1");
        assert_eq!(u.name().as_deref(), Some("a b.pkg"));
        let again = u.request(5, Some("\"x\""));
        assert!(again.contains("Range: bytes=5-\r\nIf-Range: \"x\"\r\n"), "{again}");
        assert!(!u.request(0, Some("\"x\"")).contains("ange"));
        assert!(u
            .request(5, None)
            .contains("Range: bytes=5-\r\nAuthorization: Basic bWU6YUBi\r\n"));
        assert_eq!(Url::parse("http://[::1]:81/x").unwrap().port, 81);
        assert_eq!(Url::parse("http://a.b").unwrap().path, "/");
        for no in [
            "",
            "ftp://a/b",
            "a.pkg",
            "http://",
            "http://a b/c",
            "http://a\r\nX: y/",
            "http://a:x/",
            "file:///etc/passwd",
        ] {
            assert!(Url::parse(no).is_err(), "{no:?}");
        }
        assert!(!Url::parse("http://a/b\r\nX: y").unwrap().path.contains('\r'));
    }

    #[test]
    fn follows_links() {
        let u = Url::parse("https://me:x@a.b/c/d?e").unwrap();
        assert_eq!(u.follow("/z").unwrap().path, "/z");
        assert_eq!(u.follow("z z").unwrap().path, "/c/z%20z");
        assert!(u.follow("/z").unwrap().login.is_some());
        assert!(u.follow("https://other/z").unwrap().login.is_none());
        assert_eq!(u.follow("//other/z").unwrap().host, "other");
        assert!(u.follow("http://a.b/z").is_err());
    }

    #[test]
    fn names_that_fit() {
        assert_eq!(usable("../../a:b.pkg").as_deref(), Some("a_b.pkg"));
        for none in ["", "..", "/", " . "] {
            assert_eq!(usable(none), None, "{none:?}");
        }
        assert_eq!(
            (base64(b"a"), base64(b"ab"), base64(b"abc")),
            ("YQ==".into(), "YWI=".into(), "YWJj".into())
        );
    }

    #[tokio::test]
    async fn says_which_file_and_which_part_it_is() {
        let head = b"HTTP/1.1 206 OK\r\nETag: W/\"weak\"\r\nLast-Modified: Sun\r\nContent-Range: bytes 5-9/10\r\n\r\nx";
        let a = Answer::read(&head[..]).await.unwrap();
        assert_eq!((a.same().as_deref(), a.range()), (Some("Sun"), Some((5, Some(10)))));
        let a = Answer::read(
            &b"HTTP/1.1 206 OK\r\nETag: \"s\"\r\nContent-Range: bytes 5-9/*\r\n\r\n"[..],
        )
        .await;
        let a = a.unwrap();
        assert_eq!((a.same().as_deref(), a.range()), (Some("\"s\""), Some((5, None))));
    }

    async fn whole(raw: &'static [u8]) -> io::Result<Vec<u8>> {
        let mut answer = Answer::read(raw).await?;
        let mut all = Vec::new();
        while let Some(part) = answer.next().await? {
            all.extend_from_slice(part);
        }
        Ok(all)
    }

    #[tokio::test]
    async fn reads_answers() {
        assert_eq!(
            whole(b"HTTP/1.0 200 OK\r\nContent-length: 5\r\n\r\nhello and more").await.unwrap(),
            b"hello"
        );
        assert_eq!(whole(b"HTTP/1.1 200 OK\r\n\r\nto the end").await.unwrap(), b"to the end");
        assert_eq!(whole(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n1;x=y\r\n!\r\n0\r\n\r\n").await.unwrap(), b"hello!");
        for cut in [
            &b"HTTP/1.0 200 OK\r\nContent-Length: 50\r\n\r\nhel"[..],
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhel",
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n",
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n",
            b"rubbish",
        ] {
            assert!(whole(cut).await.is_err(), "{}", String::from_utf8_lossy(cut));
        }
    }

    #[tokio::test]
    async fn gets_a_file_through_a_redirect() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = server.local_addr().unwrap();
        tokio::spawn(async move {
            for answer in [
                "HTTP/1.1 302 Found\r\nLocation: /real?x\r\n\r\n",
                "HTTP/1.1 200 OK\r\nContent-Disposition: attachment; filename*=UTF-8''My%20Game.pkg\r\nContent-Length: 2\r\n\r\nok",
                "HTTP/1.1 404 Not Found\r\n\r\n",
            ] {
                let (mut s, _) = server.accept().await.unwrap();
                let _ = s.read(&mut [0; 2000]).await;
                s.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        let url = Url::parse(&format!("http://{at}/first")).unwrap();
        let mut found = get(&url, 0, None).await.unwrap_or_else(|e| panic!("{e}"));
        assert_eq!((found.name.as_str(), found.url.path.as_str()), ("My Game.pkg", "/real?x"));
        assert_eq!(found.answer.next().await.unwrap(), Some(&b"ok"[..]));
        assert!(get(&url, 0, None).await.err().unwrap().contains("nothing at this link"));
    }
}
