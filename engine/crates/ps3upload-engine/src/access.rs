//! Who may use the engine. It has no password, so this computer only, unless whoever runs it on a
//! server lets other computers in:
//!
//! - `PS3UPLOAD_BIND`: where it listens (127.0.0.1; 0.0.0.0 in the Docker image)
//! - `PS3UPLOAD_ALLOW_IP`: the computers that may use it: addresses or ranges, with commas
//! - `PS3UPLOAD_ALLOW_HOST`: names it answers to besides its address and local names, for a reverse
//!   proxy; `*.example.com` is every name below that one

use std::net::{IpAddr, Ipv4Addr};

use axum::http::{header, HeaderMap};

#[derive(Debug, Clone, Default)]
pub struct Access {
    nets: Vec<(IpAddr, u8)>,
    hosts: Vec<String>,
    /// On a phone every other app can reach 127.0.0.1 too: only the page that was opened with this gets in.
    key: Option<String>,
}

/// The page keeps its key in this cookie.
const COOKIE: &str = "ps3upload-key";

/// Takes as long for a wrong one as for the right one.
fn equal(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (a, b)| d | (a ^ b)) == 0
}

fn plain(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(ip, IpAddr::V4),
        v4 => v4,
    }
}

fn net(text: &str) -> Result<(IpAddr, u8), String> {
    let (ip, bits) = text.split_once('/').map_or((text, None), |(ip, bits)| (ip, Some(bits)));
    let wrong = || format!("PS3UPLOAD_ALLOW_IP: {text} is not an address or a range");
    let ip: IpAddr = ip.trim().parse().map_err(|_| wrong())?;
    let all = if ip.is_ipv4() { 32 } else { 128 };
    let bits = bits.map_or(Ok(all), |b| b.trim().parse()).map_err(|_| wrong())?;
    if bits > all {
        return Err(wrong());
    }
    Ok((ip, bits))
}

fn inside((net, bits): (IpAddr, u8), ip: IpAddr) -> bool {
    let same = |a: u128, b: u128, width: u32| {
        let rest = width - u32::from(bits);
        rest >= width || a >> rest == b >> rest
    };
    match (net, ip) {
        (IpAddr::V4(a), IpAddr::V4(b)) => same(a.to_bits().into(), b.to_bits().into(), 32),
        (IpAddr::V6(a), IpAddr::V6(b)) => same(a.to_bits(), b.to_bits(), 128),
        _ => false,
    }
}

fn list(text: &str) -> impl Iterator<Item = &str> {
    text.split(',').map(str::trim).filter(|s| !s.is_empty())
}

/// `Host` without its port. An IPv6 address keeps its brackets.
fn name(authority: &str) -> &str {
    match authority.rsplit_once(':') {
        Some((host, port)) if port.bytes().all(|b| b.is_ascii_digit()) => host,
        _ => authority,
    }
}

impl Access {
    pub fn new(allow_ip: &str, allow_host: &str) -> Result<Self, String> {
        Ok(Self {
            nets: list(allow_ip).map(net).collect::<Result<_, _>>()?,
            hosts: list(allow_host).map(str::to_ascii_lowercase).collect(),
            key: None,
        })
    }

    pub fn with_key(key: String) -> Self {
        Self { key: Some(key), ..Self::default() }
    }

    pub fn is_private(&self) -> bool {
        self.key.is_some()
    }

    /// Whether the request comes from the page that was opened with the key.
    pub fn knows_key(&self, headers: &HeaderMap) -> bool {
        let Some(key) = &self.key else { return true };
        let cookies = headers.get_all(header::COOKIE).iter().filter_map(|c| c.to_str().ok());
        let mut cookies =
            cookies.flat_map(|c| c.split(';')).filter_map(|c| c.trim().split_once('='));
        cookies.any(|(name, value)| name == COOKIE && equal(value, key))
    }

    /// `/?key=...` with the right key: the cookie to keep it in.
    pub fn cookie_for(&self, path: &str, query: Option<&str>) -> Option<String> {
        let given = query?.strip_prefix("key=")?;
        let right = path == "/" && self.key.as_ref().is_some_and(|k| equal(given, k));
        right.then(|| format!("{COOKIE}={given}; Path=/; HttpOnly; SameSite=Strict"))
    }

    /// From the environment, with the address to listen on.
    pub fn from_env() -> Result<(IpAddr, Self), String> {
        let get = |name| std::env::var(name).unwrap_or_default();
        let bind = get("PS3UPLOAD_BIND");
        let bind = if bind.is_empty() {
            Ipv4Addr::LOCALHOST.into()
        } else {
            bind.parse().map_err(|_| format!("PS3UPLOAD_BIND: {bind} is not an address"))?
        };
        Ok((bind, Self::new(&get("PS3UPLOAD_ALLOW_IP"), &get("PS3UPLOAD_ALLOW_HOST"))?))
    }

    pub fn lets_in(&self, ip: IpAddr) -> bool {
        let ip = plain(ip);
        ip.is_loopback() || self.nets.iter().any(|n| inside(*n, ip))
    }

    /// A page elsewhere can point its own name at this address (DNS rebinding), but it still sends
    /// that name. Addresses and names that exist in a home only cannot be used for that.
    fn answers_to(&self, host: &str) -> bool {
        let host = host.to_ascii_lowercase();
        if ["127.0.0.1", "localhost", "[::1]"].contains(&host.as_str()) {
            return true;
        }
        let named = self.hosts.iter().any(|h| match h.strip_prefix('*') {
            Some(end) => end.starts_with('.') && host.ends_with(end) && host.len() > end.len(),
            None => *h == host,
        });
        let at_home = || {
            let address = host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>();
            address.is_ok() || host.ends_with(".local") || !host.contains('.')
        };
        named || (!self.nets.is_empty() && !host.is_empty() && at_home())
    }

    /// `Origin`, which browsers add to everything that changes something, must be this same page.
    pub fn is_own_page(&self, headers: &HeaderMap) -> bool {
        let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or_default();
        let same = |o: &header::HeaderValue| {
            *o == *format!("http://{host}") || *o == *format!("https://{host}")
        };
        self.answers_to(name(host)) && headers.get(header::ORIGIN).is_none_or(same)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn page(access: &Access, host: &'static str, origin: Option<&'static str>) -> bool {
        let host = (header::HOST, HeaderValue::from_static(host));
        let origin = origin.map(|o| (header::ORIGIN, HeaderValue::from_static(o)));
        access.is_own_page(&[Some(host), origin].into_iter().flatten().collect())
    }

    #[test]
    fn only_this_computer_unless_told() {
        let here = Access::default();
        for ok in ["127.0.0.1:19510", "localhost", "localhost:19510", "[::1]:19510"] {
            assert!(page(&here, ok, None), "{ok}");
        }
        for no in [
            "evil.com",
            "evil.com:19510",
            "127.0.0.1.evil.com",
            "localhost.evil.com:19510",
            "192.168.1.5:19510",
            "nas.local",
            "",
        ] {
            assert!(!page(&here, no, None), "{no}");
        }
        let from = |origin| page(&here, "127.0.0.1:19510", Some(origin));
        assert!(from("http://127.0.0.1:19510"));
        assert!(!from("https://evil.com") && !from("null") && !from("http://127.0.0.1:3000"));
        assert!(!here.is_own_page(&HeaderMap::new()));
        assert!(here.lets_in("127.0.0.1".parse().unwrap()));
        assert!(here.lets_in("::ffff:127.0.0.1".parse().unwrap()));
        assert!(!here.lets_in("192.168.1.5".parse().unwrap()));
    }

    #[test]
    fn on_a_phone_only_the_page_with_the_key() {
        let access = Access::with_key("secret".into());
        let with =
            |cookie| HeaderMap::from_iter([(header::COOKIE, HeaderValue::from_static(cookie))]);
        assert!(access.knows_key(&with("a=b; ps3upload-key=secret")));
        for no in ["ps3upload-key=secre", "ps3upload-key=", "other=secret", "secret", ""] {
            assert!(!access.knows_key(&with(no)), "{no}");
        }
        assert!(!access.knows_key(&HeaderMap::new()));
        assert!(access.cookie_for("/", Some("key=secret")).unwrap().contains("HttpOnly"));
        for (path, query) in
            [("/", Some("key=wrong!")), ("/", None), ("/api/x", Some("key=secret"))]
        {
            assert_eq!(access.cookie_for(path, query), None);
        }
        // Without a key nobody is asked for one, and none is given.
        assert!(Access::default().knows_key(&HeaderMap::new()));
        assert_eq!(Access::default().cookie_for("/", Some("key=")), None);
    }

    #[test]
    fn on_a_server() {
        let access =
            Access::new("192.168.1.0/24, 10.0.0.7,fd00::/8", "ps3.example.com,*.home.example");
        let access = access.unwrap();
        for ok in ["192.168.1.1", "192.168.1.255", "10.0.0.7", "::ffff:192.168.1.9", "fd12::1"] {
            assert!(access.lets_in(ok.parse().unwrap()), "{ok}");
        }
        for no in ["192.168.2.1", "10.0.0.8", "8.8.8.8", "fe80::1"] {
            assert!(!access.lets_in(no.parse().unwrap()), "{no}");
        }
        for ok in
            ["192.168.1.5:19510", "nas:19510", "nas.local", "ps3.example.com", "a.home.example"]
        {
            assert!(page(&access, ok, None), "{ok}");
        }
        for no in ["evil.com", "home.example", "xhome.example", "ps3.example.com.evil.com", ""] {
            assert!(!page(&access, no, None), "{no}");
        }
        assert!(page(&access, "ps3.example.com", Some("https://ps3.example.com")));
        assert!(!page(&access, "192.168.1.5:19510", Some("http://evil.com")));
        assert!(Access::new("0.0.0.0/0", "").unwrap().lets_in("8.8.8.8".parse().unwrap()));
        for wrong in ["house", "10.0.0.0/33", "10.0.0/8", "10.0.0.1/x"] {
            assert!(Access::new(wrong, "").is_err(), "{wrong}");
        }
    }
}
