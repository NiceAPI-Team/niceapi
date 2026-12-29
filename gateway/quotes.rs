//! Public reference prices, fetched only when an administrator requests a comparison.
//! Never attach a channel, an incoming header, or a model list to the request.
use crate::{
    db::now,
    error::{Error, Result},
};
use axum::{
    http::header,
    response::{IntoResponse, Response},
};
use bytes::Bytes;
use flate2::{Compression, read::MultiGzDecoder, write::GzEncoder};
use reqwest::Client;
use serde::{Deserialize, de::IgnoredAny};
use std::io::{Read, Write};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

const LIMIT: usize = 8 * 1024 * 1024;
const FRESH: Duration = Duration::from_secs(900);
const RETRY: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, PartialEq)]
enum Source {
    OpenRouter,
    LiteLlm,
}
impl Source {
    fn from(name: Option<&str>) -> Result<Self> {
        match name {
            Some("openrouter") => Ok(Self::OpenRouter),
            Some("litellm") => Ok(Self::LiteLlm),
            _ => Err(Error::invalid("请选择 OpenRouter 或 LiteLLM 目录")),
        }
    }

    fn url(self) -> &'static str {
        match self {
            Self::OpenRouter => "https://openrouter.ai/api/v1/models",
            Self::LiteLlm => {
                "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"
            }
        }
    }

    // Decode only the envelope; the price editor validates each field, unit and currency.
    fn accepts(self, data: &[u8]) -> bool {
        #[derive(Deserialize)]
        struct Models {
            data: Vec<Model>,
        }
        #[derive(Deserialize)]
        struct Model {
            id: Option<String>,
            pricing: Option<HashMap<String, IgnoredAny>>,
        }
        #[derive(Deserialize)]
        struct Price {
            input_cost_per_token: Option<IgnoredAny>,
            output_cost_per_token: Option<IgnoredAny>,
        }
        match self {
            Self::OpenRouter => serde_json::from_slice::<Models>(data).is_ok_and(|r| {
                r.data.iter().any(|m| {
                    m.id.as_ref().is_some_and(|id| !id.is_empty())
                        && m.pricing.as_ref().is_some_and(|p| p.contains_key("prompt"))
                })
            }),
            Self::LiteLlm => {
                serde_json::from_slice::<HashMap<String, Price>>(data).is_ok_and(|r| {
                    r.iter().any(|(name, p)| {
                        !name.is_empty()
                            && name != "sample_spec"
                            && p.input_cost_per_token.is_some()
                            && p.output_cost_per_token.is_some()
                    })
                })
            }
        }
    }

    fn parse(self, body: Vec<u8>, compressed: bool) -> Result<Snapshot> {
        let invalid = || {
            Error::new(
                502,
                "catalog_format",
                "目录格式有变，已停止导入。请核对来源文件。",
            )
        };
        let (bytes, packed) = if compressed {
            let mut bytes = Vec::new();
            MultiGzDecoder::new(body.as_slice())
                .take(LIMIT as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| invalid())?;
            if bytes.len() > LIMIT {
                return Err(Error::new(
                    502,
                    "catalog_size",
                    "目录解压后超过 8 MiB，请先筛选模型再导入。",
                ));
            }
            (bytes, body)
        } else {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
            encoder.write_all(&body).map_err(|_| Error::internal())?;
            let compressed = encoder.finish().map_err(|_| Error::internal())?;
            (body, compressed)
        };
        if !self.accepts(&bytes) {
            return Err(invalid());
        }
        // Keep the wire representation only when it saves bandwidth.
        let gzip = (packed.len() < bytes.len()).then(|| Bytes::from(packed));
        Ok(Snapshot {
            bytes: Bytes::from(bytes),
            gzip,
            fetched: now(),
            since: Instant::now(),
        })
    }

    async fn fetch(self, client: &Client) -> Result<Snapshot> {
        let failed = || {
            Error::new(
                502,
                "catalog_unavailable",
                "暂时无法读取公开目录，请稍后重试或选择本地 JSON。",
            )
        };
        let large = || {
            Error::new(
                502,
                "catalog_size",
                "公开目录超过 8 MiB，请先筛选需要的模型再导入。",
            )
        };
        let mut res = client
            .get(self.url())
            .header(header::ACCEPT, "application/json")
            .header(header::ACCEPT_ENCODING, "gzip")
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(|_| failed())?;
        if res.status() != reqwest::StatusCode::OK {
            return Err(failed());
        }
        let size = res.content_length().unwrap_or_default();
        if size > LIMIT as u64 {
            return Err(large());
        }
        let mut body = Vec::with_capacity(size as usize);
        while let Some(part) = res.chunk().await.map_err(|_| failed())? {
            if part.len() > LIMIT - body.len() {
                return Err(large());
            }
            body.extend_from_slice(&part);
        }
        let compressed = match res.headers().get(header::CONTENT_ENCODING) {
            None => false,
            Some(v) if v.as_bytes().eq_ignore_ascii_case(b"identity") => false,
            Some(v) if v.as_bytes().eq_ignore_ascii_case(b"gzip") => true,
            _ => return Err(failed()),
        };
        tokio::task::spawn_blocking(move || self.parse(body, compressed))
            .await
            .map_err(|_| Error::internal())?
    }
}

struct Snapshot {
    bytes: Bytes,
    gzip: Option<Bytes>,
    fetched: i64,
    since: Instant,
}
impl Snapshot {
    fn response(&self, compressed: bool) -> Response {
        let packed = self.gzip.as_ref().filter(|_| compressed);
        let mut response = (
            [
                (header::CONTENT_TYPE.as_str(), "application/json".to_owned()),
                (
                    header::CACHE_CONTROL.as_str(),
                    "private, no-store".to_owned(),
                ),
                ("x-niceapi-quote-fetched-at", self.fetched.to_string()),
            ],
            packed.unwrap_or(&self.bytes).clone(),
        )
            .into_response();
        let headers = response.headers_mut();
        headers.insert(
            header::VARY,
            header::HeaderValue::from_static("Accept-Encoding"),
        );
        if packed.is_some() {
            headers.insert(
                header::CONTENT_ENCODING,
                header::HeaderValue::from_static("gzip"),
            );
        }
        response
    }
}

#[derive(Default)]
struct Slot {
    data: Option<Snapshot>,
    retry_at: Option<Instant>,
}
#[derive(Default)]
pub struct Cache {
    router: Mutex<Slot>,
    lite: Mutex<Slot>,
}

impl Cache {
    pub async fn get(
        &self,
        client: &Client,
        name: Option<&str>,
        demo: bool,
        compressed: bool,
    ) -> Result<Response> {
        let source = Source::from(name)?;
        if demo {
            return Err(Error::invalid("演示环境仅支持导入本地目录文件"));
        }
        // Concurrent reads of the same catalog share a result. No database is held while fetching.
        let mut slot = match source {
            Source::OpenRouter => &self.router,
            Source::LiteLlm => &self.lite,
        }
        .lock()
        .await;
        if let Some(current) = &slot.data
            && current.since.elapsed() < FRESH
        {
            return Ok(current.response(compressed));
        }
        if slot.retry_at.is_some_and(|then| then > Instant::now()) {
            return Err(Error::new(
                429,
                "catalog_retry",
                "公开目录暂时不可用，请 30 秒后重试或导入文件。",
            ));
        }
        slot.data = None;
        slot.retry_at = Some(Instant::now() + RETRY);
        let data = source.fetch(client).await?;
        slot.retry_at = None;
        let response = data.response(compressed);
        slot.data = Some(data);
        Ok(response)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_known_catalogs_with_a_price_entry() {
        for name in [
            None,
            Some("https://example.org"),
            Some("litellm/"),
            Some(""),
            Some("OPENROUTER"),
        ] {
            assert!(Source::from(name).is_err());
        }
        let router = Source::from(Some("openrouter")).unwrap();
        let lite = Source::from(Some("litellm")).unwrap();
        let one = br#"{"data":[{"id":"m","pricing":{"prompt":"0","completion":"1e-6"}}]}"#;
        let two =
            br#"{"m":{"input_cost_per_token":0.0,"output_cost_per_token":1e-6},"sample_spec":{}}"#;
        assert!(router.accepts(one) && !router.accepts(two));
        assert!(lite.accepts(two) && !lite.accepts(one));
        for broken in [
            "",
            r#"{"data":[]}"#,
            r#"{"data":[{"id":"x"}]}"#,
            r#"{"sample_spec":{"input_cost_per_token":"x","output_cost_per_token":"y"}}"#,
            r#"{"error":"fault"}"#,
        ] {
            for source in [router, lite] {
                assert!(!source.accepts(broken.as_bytes()));
            }
        }
    }

    #[test]
    fn bounded_gzip_roundtrip_and_bad_encoding() {
        let source = Source::OpenRouter;
        let raw=serde_json::to_vec(&serde_json::json!({"data":[{"id":"model","pricing":{"prompt":"0.01"},"description":"valid price".repeat(150)}]})).unwrap();
        let snapshot = source.parse(raw.clone(), false).unwrap();
        assert!(
            !snapshot
                .response(false)
                .headers()
                .contains_key(header::CONTENT_ENCODING)
        );
        assert_eq!(
            snapshot.response(true).headers()[header::CONTENT_ENCODING],
            "gzip"
        );
        let compressed = snapshot.gzip.unwrap().to_vec();
        assert!(
            source
                .parse(compressed[..compressed.len() - 2].to_vec(), true)
                .is_err()
        );
        assert_eq!(source.parse(compressed, true).unwrap().bytes, raw);
    }

    #[tokio::test]
    async fn cached_responses_are_isolated_and_keep_the_original_timestamp() {
        let cache = Cache::default();
        let client = Client::new();
        let when = now() - 950;
        cache.router.lock().await.data = Some(Snapshot {
            bytes: Bytes::from_static(b"{}"),
            gzip: None,
            fetched: when,
            since: Instant::now(),
        });
        cache.lite.lock().await.retry_at = Some(Instant::now() + RETRY);
        assert!(
            cache
                .get(&client, Some("openrouter"), true, false)
                .await
                .is_err()
        );
        assert_eq!(
            cache
                .get(&client, Some("litellm"), false, false)
                .await
                .unwrap_err()
                .status,
            429
        );
        let response = cache
            .get(&client, Some("openrouter"), false, false)
            .await
            .unwrap();
        assert_eq!(
            response.headers()["x-niceapi-quote-fetched-at"],
            when.to_string()
        );
        assert_eq!(response.headers()["cache-control"], "private, no-store");
    }
}
