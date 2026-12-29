//! Upstream requests use a fresh header set. Public names are checked inside
//! the resolver that actually connects, never by a separate DNS preflight.
use crate::error::{Error, Result};
use axum::http::HeaderMap;
use ipnet::IpNet;
use reqwest::{
    Client,
    dns::{Addrs, Name, Resolve, Resolving},
    redirect::Policy,
};
use std::{
    collections::HashSet,
    net::{IpAddr, SocketAddr},
    sync::{Arc, LazyLock, OnceLock},
    time::Duration,
};
use url::{Host, Url};

pub fn header<'a>(h: &'a HeaderMap, key: &str) -> Option<&'a str> {
    h.get(key).and_then(|v| v.to_str().ok())
}
pub fn origin(value: &str) -> Result<String> {
    let u = Url::parse(value).map_err(|_| Error::invalid("请输入完整的服务地址"))?;
    if !matches!(u.scheme(), "http" | "https")
        || u.path() != "/"
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err(Error::invalid("服务来源只能包含协议、主机和端口"));
    }
    Ok(u.origin().ascii_serialization())
}
pub(crate) fn public_ip(ip: IpAddr) -> bool {
    static PRIVATE: LazyLock<Vec<IpNet>> = LazyLock::new(|| {
        "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4 2001::/23 2001:db8::/32 2002::/16 3fff::/20".split_whitespace().map(|s|s.parse().unwrap()).collect()
    });
    if let IpAddr::V6(v6) = ip
        && v6.segments()[0] & 0xe000 != 0x2000
    {
        return false;
    }
    !PRIVATE.iter().any(|net| net.contains(&ip))
}
struct PublicResolver;
impl Resolve for PublicResolver {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addresses = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .collect::<Vec<SocketAddr>>();
            if addresses.is_empty() || addresses.iter().any(|s| !public_ip(s.ip())) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "non-public destination",
                )
                .into());
            }
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}
pub struct Network {
    public: Client,
    trusted: Client,
    ws_trusted: OnceLock<Option<Client>>,
    ws_public: OnceLock<Option<Client>>,
    allowed: HashSet<String>,
    demo: bool,
}
impl Network {
    pub fn new(allow: &str, demo: bool) -> anyhow::Result<Self> {
        let allowed = allow
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(origin)
            .collect::<Result<HashSet<_>>>()?;
        Ok(Self {
            public: Self::build(false, false)?,
            trusted: Self::build(true, false)?,
            ws_trusted: OnceLock::new(),
            ws_public: OnceLock::new(),
            allowed,
            demo,
        })
    }
    fn build(trusted: bool, upgrade: bool) -> reqwest::Result<Client> {
        let mut builder = Client::builder()
            .user_agent(concat!("NiceAPI/", env!("CARGO_PKG_VERSION")))
            .redirect(Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(8))
            .pool_idle_timeout(Duration::from_secs(60))
            .pool_max_idle_per_host(16)
            .tcp_keepalive(Duration::from_secs(30));
        if !trusted {
            builder = builder
                .dns_resolver(Arc::new(PublicResolver))
                .https_only(true);
        }
        if upgrade {
            builder = builder.http1_only();
        }
        builder.build()
    }
    pub fn normalize(&self, raw: &str) -> Result<String> {
        if raw.contains(['?', '#', '\\']) || raw.len() > 500 || raw.chars().any(char::is_control) {
            return Err(Error::invalid("上游地址禁止查询、片段和控制字符"));
        }
        let url = Url::parse(raw).map_err(|_| Error::invalid("上游地址无效"))?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(Error::invalid("请使用不含凭据的 HTTP(S) 地址"));
        }
        if !self.allowed.contains(&url.origin().ascii_serialization()) {
            let safe = match url.host() {
                Some(Host::Ipv4(ip)) => public_ip(ip.into()),
                Some(Host::Ipv6(ip)) => public_ip(ip.into()),
                Some(Host::Domain(d)) => {
                    let d = d.trim_end_matches('.');
                    d.contains('.')
                        && !d.ends_with(".localhost")
                        && !d.ends_with(".local")
                        && !d.ends_with(".internal")
                }
                _ => false,
            };
            if self.demo || url.scheme() != "https" || !safe {
                return Err(Error::new(
                    400,
                    "unsafe_url",
                    "仅允许公网 HTTPS 或服务端明确批准的上游来源",
                ));
            }
        }
        Ok(url.as_str().trim_end_matches('/').to_owned())
    }
    pub fn approved_origin(&self, url: &Url) -> bool {
        self.allowed.contains(&url.origin().ascii_serialization())
    }
    pub fn public_client(&self) -> &Client {
        &self.public
    }
    fn trusted(&self, base: &str) -> Result<bool> {
        let normalized = self.normalize(base)?;
        let url = Url::parse(&normalized).map_err(|_| Error::invalid("上游地址无效"))?;
        Ok(self.approved_origin(&url))
    }
    pub fn client(&self, base: &str) -> Result<&Client> {
        Ok(if self.trusted(base)? {
            &self.trusted
        } else {
            &self.public
        })
    }
    /// Upgrade requires HTTP/1.1 even when TLS also advertises h2. Build these
    /// pools lazily and apply exactly the same egress policy as regular calls.
    pub fn upgrade_client(&self, base: &str) -> Result<&Client> {
        let trusted = self.trusted(base)?;
        let pool = if trusted {
            &self.ws_trusted
        } else {
            &self.ws_public
        };
        pool.get_or_init(|| Self::build(trusted, true).ok())
            .as_ref()
            .ok_or_else(Error::internal)
    }
}
pub fn remote(peer: IpAddr, headers: &HeaderMap, trusted: &[IpNet]) -> Result<IpAddr> {
    let mut ip = peer.to_canonical();
    if !trusted.is_empty()
        && trusted.iter().any(|n| n.contains(&ip))
        && headers.contains_key("x-forwarded-for")
    {
        if headers.get_all("x-forwarded-for").iter().count() != 1 {
            return Err(Error::invalid("重复的转发地址"));
        }
        let chain =
            header(headers, "x-forwarded-for").ok_or_else(|| Error::invalid("转发地址无效"))?;
        if chain.split(',').count() > 16 {
            return Err(Error::invalid("代理链过长"));
        }
        for item in chain.split(',').rev().take(16) {
            if !trusted.iter().any(|n| n.contains(&ip)) {
                break;
            }
            let addr = item
                .trim()
                .parse::<IpAddr>()
                .map_err(|_| Error::invalid("转发地址无效"))?;
            ip = addr.to_canonical();
        }
    }
    Ok(ip)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_implicit_private_access() {
        let n = Network::new("http://127.0.0.1:4433", false).unwrap();
        for invalid in [
            "http://127.0.0.1:4432",
            "https://127.1",
            "https://[::1]",
            "https://[::ffff:127.0.0.1]",
            "https://10.20.0.1",
            "https://example.com/?token=secret",
            "https://u:p@example.com",
            "https://localhost",
            "http://example.org",
        ] {
            assert!(n.normalize(invalid).is_err(), "{invalid}");
        }
        assert_eq!(
            n.normalize("http://127.0.0.1:4433/v1/").unwrap(),
            "http://127.0.0.1:4433/v1"
        );
        assert!(n.normalize("https://api.example.org/v1").is_ok());
    }
}
