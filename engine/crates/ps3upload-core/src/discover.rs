//! Finding PS3s: connects to a few ports of every address on this computer's own networks and reads
//! the greeting. Nobody is logged in and nothing is changed.
//!
//! Never the loader's port, 9021: on a PS4 or PS5 on the same network, a connection there counts as
//! something to run. Our loader says who it is on a port of its own.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use serde::Serialize;
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;
use tokio::task::JoinSet;
use tokio::time::timeout;

use crate::ftp::Ftp;

const WAIT: Duration = Duration::from_millis(700);
const AT_ONCE: usize = 96;
pub const HELPER_PORT: u16 = 9140;
pub const LOADER_NAME_PORT: u16 = 9141;
pub const FTP_PORT: u16 = 21;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Found {
    pub host: String,
    /// What answered: `PS3Upload` or `webMAN 1.47.50h MOD`.
    pub what: String,
}

/// The webMAN version in a greeting such as `webMANftpd 1.47.50h MOD [NTFS:0]`.
pub fn webman_version(banner: &str) -> Option<String> {
    let rest = banner.split_once("webMAN")?.1;
    let rest = rest.strip_prefix("ftpd").unwrap_or(rest).trim();
    Some(rest.split('[').next().unwrap_or(rest).trim().to_string())
}

/// The home networks this computer is on, as one /24 each. Wider networks are looked at only
/// around this computer's own address; VPN and link-local addresses are left out.
fn networks() -> Vec<Ipv4Addr> {
    let mut nets: Vec<Ipv4Addr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.ip() {
            IpAddr::V4(ip) if ip.is_private() => {
                let [a, b, c, _] = ip.octets();
                Some(Ipv4Addr::new(a, b, c, 0))
            }
            _ => None,
        })
        .collect();
    nets.sort();
    nets.dedup();
    nets
}

pub async fn scan() -> Vec<Found> {
    let hosts = networks().into_iter().flat_map(|net| {
        let [a, b, c, _] = net.octets();
        (1..=254).map(move |d| IpAddr::V4(Ipv4Addr::new(a, b, c, d)))
    });
    scan_hosts(hosts, [HELPER_PORT, LOADER_NAME_PORT, FTP_PORT]).await
}

/// `ports`: the helper's, the loader's name port, webMAN's FTP.
pub async fn scan_hosts(hosts: impl IntoIterator<Item = IpAddr>, ports: [u16; 3]) -> Vec<Found> {
    let mut hosts = hosts.into_iter();
    let mut running = JoinSet::new();
    let mut found = Vec::new();
    loop {
        while running.len() < AT_ONCE {
            let Some(ip) = hosts.next() else { break };
            running.spawn(probe(ip, ports));
        }
        match running.join_next().await {
            Some(result) => found.extend(result.ok().flatten()),
            None => break,
        }
    }
    found.sort_by(|a: &Found, b: &Found| a.host.cmp(&b.host));
    found
}

async fn probe(ip: IpAddr, ports: [u16; 3]) -> Option<Found> {
    let found = |what: String| Some(Found { host: ip.to_string(), what });
    let [helper, name, webman] = ports.map(|p| SocketAddr::new(ip, p));
    if let Ok(ftp) = Ftp::open(helper, WAIT).await {
        let ours = ftp.helper().is_some();
        ftp.quit().await;
        if ours {
            return found("PS3Upload".into());
        }
    }
    if loader_version(name).await.is_some() {
        return found("PS3Upload".into());
    }
    let ftp = Ftp::open(webman, WAIT).await.ok()?;
    let version = webman_version(&ftp.banner);
    ftp.quit().await;
    found(format!("webMAN {}", version?))
}

/// Where a loader says who it is: 9141 for 9021.
pub fn name_port(loader_port: u16) -> u16 {
    loader_port.wrapping_add(LOADER_NAME_PORT - crate::loader::PORT)
}

/// The version of our loader, when it runs at this address (its name port).
pub async fn loader_version(at: SocketAddr) -> Option<String> {
    let ask = async {
        let mut line = String::new();
        TcpStream::connect(at).await.ok()?.take(64).read_to_string(&mut line).await.ok()?;
        Some(line.strip_prefix("PS3Upload loader ")?.trim().to_string())
    };
    timeout(WAIT * 4, ask).await.ok()?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_webman() {
        assert_eq!(webman_version("webMANftpd 1.47.50h MOD [NTFS:0]").unwrap(), "1.47.50h MOD");
        assert_eq!(webman_version("vsFTPd 3.0.5"), None);
    }
}
