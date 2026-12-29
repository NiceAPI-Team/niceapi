//! Only the operator-supplied public page is addressable. No service data,
//! session headers or credentials are ever sent. No remote text is retained.
use crate::{adapter, config, crypto::sha, network::Network};
use chrono::{DateTime, NaiveDateTime};
use serde_json::{Value as V, json};
use std::time::Duration;
use url::{Host, Url};

const LIMIT: usize = 1024 * 1024;
pub(super) const SINCE: i64 = 946_684_800_000;
pub(super) const SKEW: i64 = 60_000;
pub(super) struct Page {
    endpoint: String,
    pub fingerprint: String,
}

pub(super) fn configured() -> std::result::Result<Page, &'static str> {
    let raw = config::var("NICEAPI_UPTIME_KUMA_PAGE").ok_or("off")?;
    Page::parse(&raw).ok_or("invalid")
}

impl Page {
    fn parse(raw: &str) -> Option<Self> {
        if raw.len() > 350 || !raw.is_ascii() {
            return None;
        }
        let url = Url::parse(raw).ok()?;
        let Host::Domain(host) = url.host()? else {
            return None;
        };
        // Reconstruct exactly instead of accepting normalization of userinfo,
        // encoded paths, unusual ports, query parameters or relative segments.
        let slug = url.path().strip_prefix("/status/")?;
        if host.len() > 253
            || !host.contains('.')
            || host.split('.').any(|s| {
                s.is_empty()
                    || s.len() > 63
                    || s.starts_with('-')
                    || s.ends_with('-')
                    || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
            || [
                ".local",
                ".localhost",
                ".internal",
                ".lan",
                ".home.arpa",
                ".onion",
            ]
            .iter()
            .any(|suffix| host.ends_with(*suffix))
            || !(1..=64).contains(&slug.len())
            || !slug.as_bytes()[0].is_ascii_alphanumeric()
            || !slug
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
            || raw != format!("https://{host}/status/{slug}")
        {
            return None;
        }
        Some(Self {
            endpoint: format!("https://{host}/api/status-page/heartbeat/{slug}"),
            fingerprint: sha(raw),
        })
    }

    fn request(&self, net: &Network) -> reqwest::RequestBuilder {
        net.public_client()
            .get(&self.endpoint)
            .header("accept", "application/json")
            .timeout(Duration::from_secs(6))
    }

    pub async fn load(&self, net: &Network) -> std::result::Result<V, &'static str> {
        let reply = self.request(net).send().await.map_err(|_| "network")?;
        if reply.status().as_u16() != 200 {
            return Err("response");
        }
        if reply.content_length().is_some_and(|n| n > LIMIT as u64) {
            return Err("format");
        }
        let body = adapter::limited(reply, LIMIT).await.map_err(|_| "format")?;
        let data: V = serde_json::from_slice(&body).map_err(|_| "format")?;
        samples(&data, crate::db::now()).ok_or("format")
    }
}

pub(super) fn valid_id(s: &str) -> bool {
    (1..=10).contains(&s.len()) && !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit())
}
fn millis(v: &V, t: i64) -> Option<i64> {
    let s = v.as_str().filter(|s| s.len() <= 40)?;
    let at = DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.timestamp_millis())
        .or_else(|| {
            NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f")
                .ok()
                .map(|d| d.and_utc().timestamp_millis())
        })?;
    (SINCE..=t + SKEW).contains(&at).then_some(at)
}

// Use the greatest heartbeat UTC timestamp. Kuma normally returns oldest first.
// Missing, malformed or future-dated beats must never produce a healthy result.
fn latest(beats: &V, uptime: &V, t: i64) -> Option<V> {
    let beats = beats.as_array().filter(|a| a.len() <= 200)?;
    let mut last = None;
    for beat in beats {
        let at = millis(&beat["time"], t)?;
        if last.is_none_or(|(prev, _)| at >= prev) {
            last = Some((at, beat["status"].as_u64().filter(|s| *s <= 3)?));
        }
    }
    let (at, status) = last?;
    let ratio = uptime.as_f64().filter(|n| (0.0..=1.0).contains(n));
    Some(json!({"at":at,"status":status,"ratio":ratio}))
}

fn samples(data: &V, t: i64) -> Option<V> {
    let beats = data["heartbeatList"]
        .as_object()
        .filter(|o| o.len() <= 256)?;
    let uptime = data["uptimeList"].as_object()?;
    let mut out = json!({});
    for (id, list) in beats {
        if !valid_id(id) {
            return None;
        }
        out[id] = json!(latest(
            list,
            uptime.get(&format!("{id}_24")).unwrap_or(&V::Null),
            t
        ));
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn operator_page_is_canonical_public_https_and_header_free() {
        let page = Page::parse("https://status.example.org/status/edge-1").unwrap();
        let net = Network::new("http://127.0.0.1:8080", false).unwrap();
        let req = page.request(&net).build().unwrap();
        assert_eq!(
            req.url().as_str(),
            "https://status.example.org/api/status-page/heartbeat/edge-1"
        );
        assert_eq!(req.method(), "GET");
        assert_eq!(req.headers().len(), 1);
        assert_eq!(req.headers()["accept"], "application/json");
        for raw in [
            "http://127.0.0.1:8080/status/demo",
            "https://127.0.0.1/status/demo",
            "https://[::1]/status/demo",
            "https://2130706433/status/demo",
            "https://site.internal/status/demo",
            "https://localhost/status/demo",
            "https://status.example.org:444/status/demo",
            "http://status.example.org/status/demo",
            "https://u:p@status.example.org/status/demo",
            "https://status.example.org/status/demo#x",
            "https://status.example.org/status/demo?token=blocked",
            "https://status.example.org/status/x/../demo",
            "https://status.example.org/status/one%2Ftwo",
            "https://status.example.org/status/one/two",
            "https://status.example.org/api/status-page/demo",
            "https://status.example.org/status/",
        ] {
            assert!(Page::parse(raw).is_none())
        }
    }

    #[test]
    fn kuma_uses_latest_utc_sample_without_retaining_monitor_secrets() {
        let t = 1_735_689_600_123;
        let raw = json!({"config":{"name":"private"},"heartbeatList":{
            "42":[{"time":"2024-12-31 23:59:00","status":1},
                  {"time":"2025-01-01 00:00:00.123","status":0,"msg":"private","ping":37},
                  {"time":"2024-12-31T23:59:01Z","status":2}],
            "43":[],"44":[{"time":"2035-01-01T00:00:00Z","status":1}],
            "45":[{"time":"2025-01-01T00:00:00Z","status":3}],
            "46":[{"time":"2025-01-01T00:00:00Z","status":8}]},
            "uptimeList":{"42_24":0.96587,"42_720":1,"45_24":50}});
        let clean = samples(&raw, t).unwrap();
        assert_eq!(clean["42"], json!({"at":t,"status":0,"ratio":0.96587}));
        assert_eq!(clean["45"]["status"], 3);
        assert!(clean["45"]["ratio"].is_null());
        for k in ["43", "44", "46"] {
            assert!(clean[k].is_null())
        }
        assert!(!clean.to_string().contains("private"));
        assert!(
            samples(
                &json!({"heartbeatList":{"__proto__":[]},"uptimeList":{}}),
                t
            )
            .is_none()
        );
    }
}
