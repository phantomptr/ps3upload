//! webMAN MOD's web commands. They are plain GET requests and answer HTML made for people, except
//! `/popup.ps3=<text>`, which gives the text back with `@infoN` filled in and shows nothing on
//! the TV. That is what the status here reads.

use std::io;
use std::net::SocketAddr;
use std::time::Duration;

use serde::Serialize;
use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;

const WAIT: Duration = Duration::from_secs(8);
/// Starting an install closes things on the PS3 first.
const INSTALL_WAIT: Duration = Duration::from_secs(45);
const MAX_BODY: u64 = 512 * 1024;
/// webMAN reads a request into 2048 bytes once, and calls more than about 1400 unstable.
const MAX_REQUEST: usize = 1300;

#[derive(Debug, Error)]
pub enum WebError {
    #[error("The PS3's web commands do not answer: {0}")]
    Io(#[from] io::Error),
    #[error("The PS3's web commands did not answer in time")]
    Timeout,
    #[error("This is too long to send to the PS3")]
    TooLong,
    #[error("The PS3 sent an answer PS3Upload does not understand")]
    Protocol,
    #[error("This webMAN version does not have this command")]
    Unsupported,
    #[error("{0}")]
    Refused(String),
}

type Result<T> = std::result::Result<T, WebError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Power {
    Shutdown,
    Restart,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Sensors {
    pub cpu_c: Option<u8>,
    pub rsx_c: Option<u8>,
    pub fan_percent: Option<u8>,
    /// A program has the fan, not the PS3 itself. `None`: cannot be told.
    pub fan_taken: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct WebMan {
    addr: SocketAddr,
}

impl WebMan {
    pub fn new(addr: SocketAddr) -> Self {
        Self { addr }
    }

    async fn get(&self, target: &str, wait: Duration) -> Result<(u16, String)> {
        let request = format!("GET {target} HTTP/1.1\r\nHost: ps3\r\nConnection: close\r\n\r\n");
        if request.len() > MAX_REQUEST {
            return Err(WebError::TooLong);
        }
        timeout(wait, async {
            let mut stream = TcpStream::connect(self.addr).await?;
            // One write: webMAN reads the request with a single recv.
            stream.write_all(request.as_bytes()).await?;
            let mut raw = Vec::new();
            match stream.take(MAX_BODY).read_to_end(&mut raw).await {
                Ok(_) => {}
                // It may reset the connection right after the answer.
                Err(_) if !raw.is_empty() => {}
                Err(e) => return Err(e.into()),
            }
            let text = String::from_utf8_lossy(&raw);
            let (head, body) = text.split_once("\r\n\r\n").ok_or(WebError::Protocol)?;
            let code = head.split(' ').nth(1).and_then(|c| c.parse().ok());
            Ok((code.ok_or(WebError::Protocol)?, body.to_string()))
        })
        .await
        .map_err(|_| WebError::Timeout)?
    }

    /// webMAN's `@infoN` text. The numbers are listed in docs/WEBMAN.md.
    pub async fn info(&self, number: u8) -> Result<String> {
        let (code, body) = self.get(&format!("/popup.ps3=@info{number}"), WAIT).await?;
        // Versions without the raw form answer a web page.
        if code != 200 || body.contains('<') || body.contains("@info") {
            return Err(WebError::Unsupported);
        }
        Ok(body.trim_matches(|c: char| c.is_whitespace() || c == '\0').to_string())
    }

    pub async fn sensors(&self) -> Result<Sensors> {
        Ok(parse_sensors(&self.info(9).await?))
    }

    /// Shows a message on the TV.
    pub async fn notify(&self, message: &str) -> Result<()> {
        // '@' and '$' start webMAN's own text codes, '&' its options.
        let plain: String =
            message.chars().filter(|c| !c.is_control() && !"@$&".contains(*c)).take(150).collect();
        self.get(&format!("/popup.ps3?{}", encode(&plain)), WAIT).await.map(|_| ())
    }

    /// Starts installing a package that is on the PS3, and keeps the file. The PS3 only says that
    /// the install started; the rest is on its screen.
    pub async fn install(&self, path: &str) -> Result<()> {
        // Inside a path these would be read as options ("?restart.ps3") or a second command.
        if path.contains(['?', '&', ';', '$', '@']) {
            return Err(WebError::Refused(
                "Rename the package first: its path has one of these characters: ? & ; $ @".into(),
            ));
        }
        let (code, body) = self.get(&format!("/install_ps3{}", encode(path)), INSTALL_WAIT).await?;
        let text = strip_tags(&body);
        if text.contains("install from XMB") {
            return Err(WebError::Refused(
                "The PS3 is in a game or app. Go back to its home menu (XMB) and try again.".into(),
            ));
        }
        if code >= 400 || text.contains("ERROR") {
            return Err(WebError::Refused("The PS3 did not start the install.".into()));
        }
        Ok(())
    }

    pub async fn power(&self, what: Power) -> Result<()> {
        let target = match what {
            Power::Shutdown => "/shutdown.ps3",
            Power::Restart => "/restart.ps3",
        };
        let (code, _) = self.get(target, WAIT).await?;
        if code >= 400 {
            return Err(WebError::Refused("The PS3 did not accept this.".into()));
        }
        Ok(())
    }
}

/// Percent-encodes everything but plain path characters. webMAN reads '+' as a space and ';/' as
/// the start of a second command, so both must be encoded.
fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || b"/-_.".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn strip_tags(html: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for c in html.chars() {
        match c {
            '<' => tag = true,
            '>' => tag = false,
            c if !tag => out.push(c),
            _ => {}
        }
    }
    out
}

/// Reads our helper's `cpu=61 rsx=57 fan=38 mode=0`.
pub fn parse_helper_info(text: &str) -> Sensors {
    let number = |key: &str| {
        text.split(' ').find_map(|f| f.strip_prefix(key)?.strip_prefix('=')?.parse::<u8>().ok())
    };
    let warm = |v: Option<u8>| v.filter(|v| *v > 0);
    Sensors {
        cpu_c: warm(number("cpu")),
        rsx_c: warm(number("rsx")),
        fan_percent: number("fan"),
        fan_taken: number("policy").filter(|p| *p > 0).map(|p| p != 1),
    }
}

/// The PS3's clock, in seconds since 1970; its helper says it since 0.0.12.
pub fn parse_helper_time(text: &str) -> Option<i64> {
    text.split(' ').find_map(|f| f.strip_prefix("time=")?.trim().parse().ok()).filter(|t| *t > 0)
}

/// Reads `CPU: 52°C  RSX: 55°C  FAN: 40%`, and the shorter `CPU: 52C | RSX: 55C` that ends an FTP
/// listing.
pub fn parse_sensors(text: &str) -> Sensors {
    let number = |label: &str| -> Option<u8> {
        let after = text.split_once(label)?.1.trim_start();
        let digits: String = after.chars().take_while(char::is_ascii_digit).collect();
        digits.parse().ok()
    };
    // A sensor webMAN could not read is 0.
    let warm = |v: Option<u8>| v.filter(|v| *v > 0);
    Sensors {
        cpu_c: warm(number("CPU:")),
        rsx_c: warm(number("RSX:")),
        fan_percent: number("FAN:"),
        fan_taken: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sensors() {
        let s = parse_sensors("CPU: 62°C  RSX: 58°C  FAN: 41%   ");
        assert_eq!((s.cpu_c, s.rsx_c, s.fan_percent), (Some(62), Some(58), Some(41)));
        let s = parse_sensors("[/] [CPU: 0C | RSX: 55C]");
        assert_eq!((s.cpu_c, s.rsx_c, s.fan_percent), (None, Some(55), None));
        assert_eq!(parse_sensors("[/dev_hdd0] [ 1.0 GB]"), Sensors::default());
    }

    #[test]
    fn reads_the_helpers_line() {
        let s = parse_helper_info("cpu=61 rsx=0 fan=-1 mode=0");
        assert_eq!((s.cpu_c, s.rsx_c, s.fan_percent, s.fan_taken), (Some(61), None, None, None));
        assert_eq!(parse_helper_info("fan=38 mode=0 policy=2").fan_taken, Some(true));
        assert_eq!(parse_helper_info("fan=38 mode=0 policy=1").fan_taken, Some(false));
        assert_eq!(parse_helper_time("cpu=61 policy=1 time=1798000000\r"), Some(1_798_000_000));
        assert_eq!(parse_helper_time("cpu=61 policy=1"), None);
    }

    #[test]
    fn encodes_paths() {
        assert_eq!(encode("/dev_hdd0/a b+c;/é.pkg"), "/dev_hdd0/a%20b%2Bc%3B/%C3%A9.pkg");
    }
}
