//! Finding PS3s: connects to the FTP port of every address on this computer's own networks and
//! reads the greeting. webMAN says its name there; nobody is logged in and nothing is changed.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use serde::Serialize;
use tokio::task::JoinSet;

use crate::ftp::Ftp;

const WAIT: Duration = Duration::from_millis(700);
const AT_ONCE: usize = 64;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Found {
    pub host: String,
    pub version: String,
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

pub async fn scan(port: u16) -> Vec<Found> {
    let hosts = networks().into_iter().flat_map(|net| {
        let [a, b, c, _] = net.octets();
        (1..=254).map(move |d| IpAddr::V4(Ipv4Addr::new(a, b, c, d)))
    });
    scan_hosts(hosts, port).await
}

pub async fn scan_hosts(hosts: impl IntoIterator<Item = IpAddr>, port: u16) -> Vec<Found> {
    let mut hosts = hosts.into_iter();
    let mut running = JoinSet::new();
    let mut found = Vec::new();
    loop {
        while running.len() < AT_ONCE {
            let Some(ip) = hosts.next() else { break };
            running.spawn(probe(ip, port));
        }
        match running.join_next().await {
            Some(result) => found.extend(result.ok().flatten()),
            None => break,
        }
    }
    found.sort_by(|a: &Found, b: &Found| a.host.cmp(&b.host));
    found
}

async fn probe(ip: IpAddr, port: u16) -> Option<Found> {
    let ftp = Ftp::open(SocketAddr::new(ip, port), WAIT).await.ok()?;
    let version = webman_version(&ftp.banner);
    ftp.quit().await;
    Some(Found { host: ip.to_string(), version: version? })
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
