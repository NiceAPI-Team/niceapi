use crate::{crypto, network::origin};
use ipnet::IpNet;
use std::{env, net::IpAddr, path::PathBuf};

pub struct Config {
    pub host: IpAddr,
    pub port: u16,
    pub dir: PathBuf,
    pub zone: String,
    pub origin: Option<String>,
    pub allow: String,
    pub trusted: Vec<IpNet>,
    pub setup: String,
    pub metrics: Option<String>,
    pub limit: usize,
    pub demo: bool,
}
pub fn var(key: &str) -> Option<String> {
    env::var(key).ok().filter(|s| !s.trim().is_empty())
}
impl Config {
    pub fn read(demo: bool) -> anyhow::Result<Self> {
        let read = |name: &str, fallback: &str| var(name).unwrap_or_else(|| fallback.to_string());
        let host = read("NICEAPI_HOST", "127.0.0.1");
        let host: IpAddr = if host == "localhost" {
            "127.0.0.1"
        } else {
            &host
        }
        .parse()?;
        let port = read("NICEAPI_PORT", "4198").parse()?;
        let origin = var("NICEAPI_ORIGIN").map(|s| origin(&s)).transpose()?;
        // Container NAT sees a non-loopback interface even when the host
        // publishes only to 127.0.0.1. Restrict this exception to that exact
        // local origin and an explicit bridge-mode binding.
        let bridge = host.is_unspecified()
            && var("NICEAPI_CONTAINER_LOOPBACK").as_deref() == Some("1")
            && origin.as_deref() == Some(&format!("http://127.0.0.1:{port}"));
        anyhow::ensure!(
            host.is_loopback()
                || bridge
                || origin.as_deref().is_some_and(|s| s.starts_with("https://")),
            "外部访问需要设置 HTTPS 的 NICEAPI_ORIGIN"
        );
        anyhow::ensure!(
            !demo || (host.is_loopback() && origin.is_none()),
            "演示服务仅限本机访问"
        );
        let setup = var("NICEAPI_SETUP_TOKEN").unwrap_or_else(crypto::token);
        anyhow::ensure!(
            (16..=240).contains(&setup.len()),
            "初始化口令需为 16 至 240 字节"
        );
        let metrics = var("NICEAPI_METRICS_TOKEN");
        anyhow::ensure!(
            metrics.as_ref().is_none_or(|v| v.len() >= 24),
            "指标令牌长度不足"
        );
        let limit: usize = read("NICEAPI_MAX_BODY_MB", "8").parse()?;
        anyhow::ensure!((1..=64).contains(&limit), "请求上限应为 1 至 64 MB");
        let trusted = read("NICEAPI_TRUSTED_PROXIES", "")
            .split(',')
            .map(str::trim)
            .filter(|x| !x.is_empty())
            .map(|s| {
                s.parse::<IpNet>()
                    .or_else(|_| s.parse::<IpAddr>().map(IpNet::from))
            })
            .collect::<std::result::Result<_, _>>()?;
        // Demo mode can never point at an operator's real data directory.
        let dir = if demo {
            env::temp_dir().join(crypto::id("niceapi-demo"))
        } else {
            PathBuf::from(read("NICEAPI_DATA", ".niceapi"))
        };
        Ok(Self {
            dir,
            host,
            port,
            zone: read("NICEAPI_TIMEZONE", "Asia/Shanghai"),
            origin,
            setup,
            metrics,
            allow: read("NICEAPI_ALLOW_ORIGINS", ""),
            trusted,
            limit: limit * 1024 * 1024,
            demo,
        })
    }
}
