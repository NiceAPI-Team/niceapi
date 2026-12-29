//! Provider details are subsets of an existing counter, never extra tokens.
//! Only counters supplied by a provider can drive a metered surcharge.
use crate::money::Usage;
use serde::{Deserialize, Serialize};
use serde_json::Value as V;

// Service tier is an upstream fact. The client request (including auto or
// priority) is never treated as proof that a particular tier was served.
#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Service {
    #[default]
    Unreported,
    #[serde(alias = "default")]
    Standard,
    Priority,
    Fast,
    Flex,
    Scale,
    Batch,
}
impl Service {
    pub fn missing(&self) -> bool {
        *self == Self::Unreported
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Standard => "standard",
            Self::Priority => "priority",
            Self::Fast => "fast",
            Self::Flex => "flex",
            Self::Scale => "scale",
            Self::Batch => "batch",
            Self::Unreported => "unreported",
        }
    }
    pub fn read(v: &V) -> Self {
        match v.as_str() {
            Some("default" | "standard") => Self::Standard,
            Some("priority") => Self::Priority,
            Some("fast") => Self::Fast,
            Some("flex") => Self::Flex,
            Some("scale") => Self::Scale,
            Some("batch") => Self::Batch,
            _ => Self::Unreported,
        }
    }
}
#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Detail {
    #[serde(skip_serializing_if = "is_zero")]
    pub images: i64,
    #[serde(skip_serializing_if = "is_zero")]
    pub characters: i64,
    #[serde(skip_serializing_if = "is_zero")]
    pub audio_seconds: i64,
    #[serde(skip_serializing_if = "Service::missing")]
    pub service_tier: Service,
    pub audio_input: i64,
    pub audio_read: i64,
    pub audio_output: i64,
    pub image_input: i64,
    pub image_read: i64,
    pub image_output: i64,
    pub video_input: i64,
    pub video_read: i64,
    pub reasoning: i64,
    pub write30m: i64,
    pub write12h: i64,
    pub web_search: i64,
    pub web_fetch: i64,
    pub ambiguous_media: bool,
}
pub const EXTRAS: [(&str, &str); 11] = [
    ("audioInput", "input"),
    ("audioRead", "read"),
    ("audioOutput", "output"),
    ("imageInput", "input"),
    ("imageRead", "read"),
    ("imageOutput", "output"),
    ("videoInput", "input"),
    ("videoRead", "read"),
    ("reasoning", "output"),
    ("write30m", "write"),
    ("write12h", "write"),
];
fn is_zero(n: &i64) -> bool {
    *n == 0
}
impl Detail {
    pub fn empty(&self) -> bool {
        *self == Self::default()
    }
    pub fn counts(self) -> [i64; 11] {
        [
            self.audio_input,
            self.audio_read,
            self.audio_output,
            self.image_input,
            self.image_read,
            self.image_output,
            self.video_input,
            self.video_read,
            self.reasoning,
            self.write30m,
            self.write12h,
        ]
    }
    pub fn valid(self, u: Usage) -> bool {
        (0..=10).contains(&self.images)
            && (0..=100_000_000).contains(&self.characters)
            && (0..=86400).contains(&self.audio_seconds)
            && self
                .counts()
                .into_iter()
                .chain([self.web_search, self.web_fetch])
                .all(|n| (0..=100_000_000).contains(&n))
            && self.audio_input + self.image_input + self.video_input <= u.input
            && self.audio_read + self.image_read + self.video_read <= u.read
            && self.reasoning + self.audio_output + self.image_output <= u.output
            && self.write30m + self.write12h <= u.write
    }
    pub fn read(family: &str, v: &V, u: Usage) -> Option<Self> {
        let n = |value: &V| {
            if value.is_null() {
                Some(0)
            } else {
                value.as_i64().filter(|i| (0..=100_000_000).contains(i))
            }
        };
        let mut d = Self {
            service_tier: Service::read(&v["service_tier"]),
            ..Self::default()
        };
        match family {
            "anthropic" => {
                d.web_search = n(&v["server_tool_use"]["web_search_requests"])?;
                d.web_fetch = n(&v["server_tool_use"]["web_fetch_requests"])?;
                let created = &v["cache_creation"];
                if !created["ephemeral_5m_input_tokens"].is_null()
                    && n(&created["ephemeral_5m_input_tokens"])? != u.write
                {
                    return None;
                }
            }
            "gemini" => {
                let modality = |source: &str, kind: &str| {
                    v[source]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|item| item["modality"] == kind)
                        .try_fold(0_i64, |a, m| a.checked_add(n(&m["tokenCount"])?))
                };
                let input = |kind: &str| {
                    Some(
                        modality("promptTokensDetails", kind)?
                            + modality("toolUsePromptTokensDetails", kind)?,
                    )
                };
                d.audio_read = modality("cacheTokensDetails", "AUDIO")?;
                d.image_read = modality("cacheTokensDetails", "IMAGE")?;
                d.video_read = modality("cacheTokensDetails", "VIDEO")?;
                d.audio_input = input("AUDIO")? - d.audio_read;
                d.image_input = input("IMAGE")? - d.image_read;
                d.video_input = input("VIDEO")? - d.video_read;
                d.reasoning = n(&v["thoughtsTokenCount"])?;
                d.audio_output = modality("candidatesTokensDetails", "AUDIO")?;
                d.image_output = modality("candidatesTokensDetails", "IMAGE")?;
                d.ambiguous_media = u.read > 0
                    && v["cacheTokensDetails"].as_array().is_none_or(Vec::is_empty)
                    && d.audio_input + d.image_input + d.video_input > 0;
            }
            _ => {
                let input = if !v["prompt_tokens_details"].is_null() {
                    &v["prompt_tokens_details"]
                } else {
                    &v["input_tokens_details"]
                };
                let output = if !v["completion_tokens_details"].is_null() {
                    &v["completion_tokens_details"]
                } else {
                    &v["output_tokens_details"]
                };
                let cached = &input["cached_tokens_details"];
                d.audio_read = n(&cached["audio_tokens"])?;
                d.image_read = n(&cached["image_tokens"])?;
                d.video_read = n(&cached["video_tokens"])?;
                d.audio_input = n(&input["audio_tokens"])? - d.audio_read;
                d.image_input = n(&input["image_tokens"])? - d.image_read;
                d.video_input = n(&input["video_tokens"])? - d.video_read;
                d.audio_output = n(&output["audio_tokens"])?;
                d.image_output = n(&output["image_tokens"])?;
                d.reasoning = n(&output["reasoning_tokens"])?;
                let writes = &input["cache_write_tokens_details"];
                d.write30m = n(&writes["ttl_30m_tokens"])?;
                d.write12h = n(&writes["ttl_12h_tokens"])?;
                if !writes.is_null() && (!writes.is_object() || d.write30m + d.write12h != u.write)
                {
                    return None;
                }
                d.ambiguous_media = u.read > 0
                    && !cached.is_object()
                    && d.audio_input + d.image_input + d.video_input > 0;
            }
        }
        if d.ambiguous_media {
            // Preserve the known totals. Never guess which modality hit cache.
            d.audio_input = 0;
            d.image_input = 0;
            d.video_input = 0;
        }
        Some(d)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn read_non_overlapping_meters() {
        let oa=Usage::read_from("openai",&json!({"input_tokens":12000,"output_tokens":200,"input_tokens_details":{"cached_tokens":4000,"cache_write_tokens":7000,"cache_write_tokens_details":{"ttl_30m_tokens":3000,"ttl_12h_tokens":4000}},"output_tokens_details":{"reasoning_tokens":55}})).unwrap();
        assert_eq!(
            (
                oa.input,
                oa.read,
                oa.write,
                oa.detail.write30m,
                oa.detail.write12h,
                oa.detail.reasoning
            ),
            (1000, 4000, 7000, 3000, 4000, 55)
        );
        let cl=Usage::read_from("anthropic",&json!({"input_tokens":4,"output_tokens":3,"cache_creation_input_tokens":90,"cache_creation":{"ephemeral_5m_input_tokens":20,"ephemeral_1h_input_tokens":70},"server_tool_use":{"web_search_requests":2}})).unwrap();
        assert_eq!((cl.write, cl.write1h, cl.detail.web_search), (20, 70, 2));
        let gem=Usage::read_from("gemini",&json!({"promptTokenCount":500,"cachedContentTokenCount":90,"promptTokensDetails":[{"modality":"AUDIO","tokenCount":300}],"cacheTokensDetails":[{"modality":"AUDIO","tokenCount":40}],"candidatesTokenCount":77,"thoughtsTokenCount":34,"candidatesTokensDetails":[{"modality":"IMAGE","tokenCount":45}]})).unwrap();
        assert_eq!(
            (
                gem.input,
                gem.read,
                gem.output,
                gem.detail.audio_input,
                gem.detail.audio_read,
                gem.detail.image_output,
                gem.detail.reasoning
            ),
            (410, 90, 111, 260, 40, 45, 34)
        );
        assert!(Usage::read_from("openai",&json!({"prompt_tokens":2,"completion_tokens":5,"completion_tokens_details":{"reasoning_tokens":6}})).is_none());
        assert!(Usage::read_from("anthropic",&json!({"input_tokens":4,"output_tokens":3,"cache_creation_input_tokens":90,"cache_creation":{"ephemeral_5m_input_tokens":42,"ephemeral_1h_input_tokens":70}})).is_none());
    }
}
