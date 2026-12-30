use crate::{
    access::Access,
    catalog::model_name,
    crypto::{id, sha},
    db::{Store, now},
    error::{Error, Result, flag, number},
    ledger::Outcome,
    money,
    network::header,
    routing::Lane,
    server::json_body,
};
use axum::http::HeaderMap;
use bytes::Bytes;
use rusqlite::params;
use serde_json::{Value as V, json};
use std::collections::HashMap;

pub struct File {
    pub field: String,
    pub content: Bytes,
    pub mime: String,
    pub filename: String,
}
#[derive(Default)]
pub struct Chain {
    pub previous: Option<String>,
    pub remote: Option<String>,
    pub handle: Option<String>,
    pub hours: i64,
    pub history: i64,
}
pub struct Input {
    pub endpoint: String,
    pub alias: String,
    pub body: V,
    pub files: Vec<File>,
    pub stream: bool,
    pub counting: bool,
    pub input: i64,
    pub output: i64,
    pub chain: Chain,
    pub vector: i64,
}
pub fn route(path: &str) -> Option<(&'static str, Option<&str>)> {
    if crate::jobs::vendors::submit(path).is_some() {
        return Some(("mj", None));
    }
    if crate::video::PATHS.contains(&path) {
        return Some(("video", None));
    }
    let endpoint = match path {
        "/api/play" | "/v1/chat/completions" => "chat",
        "/v1/messages" => "messages",
        "/v1/responses" => "responses",
        "/v1/responses/compact" => "compactResponses",
        "/v1/tools/search" => "toolsSearch",
        "/v1/tools/fetch" => "toolsFetch",
        "/v1/completions" => "completion",
        "/v1/embeddings" => "embedding",
        p if p.starts_with("/v1/engines/") => {
            let name = p
                .strip_prefix("/v1/engines/")?
                .strip_suffix("/embeddings")?;
            if name.is_empty() || name.contains('/') {
                return None;
            }
            return Some(("embedding", Some(name)));
        }
        "/v1/images/generations" => "image",
        "/v1/images/edits" => "imageEdit",
        "/v1/audio/speech" => "speech",
        "/v1/audio/transcriptions" => "transcription",
        "/v1/audio/translations" => "translation",
        "/v1/rerank" => "rerank",
        "/v1/moderations" => "moderation",
        "/v1/messages/count_tokens" => "countMessages",
        "/v1/responses/input_tokens" => "countResponses",
        _ => {
            let alias = [
                "/v1beta/models/",
                "/v1beta1/models/",
                "/v1/models/",
                "/v1/publishers/google/models/",
                "/v1beta1/publishers/google/models/",
            ]
            .iter()
            .find_map(|prefix| path.strip_prefix(prefix))?;
            let (name, op) = alias.rsplit_once(':')?;
            let e = match op {
                "streamGenerateContent" | "generateContent" => "generate",
                "countTokens" => "countGenerate",
                "embedContent" => "embedContent",
                "batchEmbedContents" => "batchEmbedContents",
                _ => return None,
            };
            return Some((e, Some(name)));
        }
    };
    Some((endpoint, None))
}
fn bad_upload() -> Error {
    Error::invalid("请使用有效的 multipart/form-data 文件表单")
}
async fn multipart(body: Bytes, content_type: &str) -> Result<(V, Vec<File>)> {
    let boundary = multer::parse_boundary(content_type).map_err(|_| bad_upload())?;
    let all = futures_util::stream::once(async { Ok::<Bytes, std::io::Error>(body) });
    let mut form = multer::Multipart::new(all, boundary);
    let mut data = json!({});
    let mut files = Vec::new();
    let mut count = 0;
    while let Some(field) = form.next_field().await.map_err(|_| bad_upload())? {
        count += 1;
        if count > 80 {
            return Err(bad_upload());
        }
        let name = field.name().ok_or_else(bad_upload)?.to_owned();
        if name.len() > 96
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-[]".contains(&c))
        {
            return Err(bad_upload());
        }
        if let Some(file) = field.file_name() {
            if !matches!(name.as_str(), "file" | "image" | "image[]" | "mask") || files.len() >= 16
            {
                return Err(bad_upload());
            }
            let mime = field
                .content_type()
                .map(ToString::to_string)
                .unwrap_or_else(|| "application/octet-stream".into());
            let ext = file
                .rsplit_once('.')
                .map(|(_, x)| x)
                .filter(|x| x.len() <= 8 && x.bytes().all(|c| c.is_ascii_alphanumeric()))
                .unwrap_or("bin");
            let filename = format!("upload.{ext}");
            let content = field.bytes().await.map_err(|_| bad_upload())?;
            if content.is_empty() {
                return Err(bad_upload());
            }
            files.push(File {
                field: name,
                filename,
                content,
                mime,
            });
        } else {
            let value = field.text().await.map_err(|_| bad_upload())?;
            if value.len() > 65_536 || data.get(&name).is_some() {
                return Err(bad_upload());
            }
            data[&name] = match name.as_str() {
                "n" => json!(value.parse::<i64>().map_err(|_| bad_upload())?),
                "stream" => json!(value.parse::<bool>().map_err(|_| bad_upload())?),
                _ => json!(value),
            };
        }
    }
    if files.is_empty() {
        return Err(bad_upload());
    }
    Ok((data, files))
}
impl Input {
    pub async fn parse(path: &str, h: &HeaderMap, bytes: Bytes) -> Result<Self> {
        if path == "/v1/alpha/search" {
            return Err(Error::new(
                501,
                "codex_search_unsupported",
                "此接口需要专用 Codex 服务。独立搜索请使用 /v1/tools/search",
            ));
        }
        let estimate = path == "/v1/estimate";
        let (ep, url_model) = if estimate {
            ("chat", None)
        } else {
            route(path).ok_or_else(Error::missing)?
        };
        let (mut body, files) = if matches!(ep, "transcription" | "translation" | "imageEdit") {
            multipart(bytes, header(h, "content-type").unwrap_or("")).await?
        } else {
            (json_body(&bytes)?, vec![])
        };
        if (estimate || path == "/api/play") && body.get("model").is_some_and(|v| !v.is_string()) {
            return Err(Error::invalid("外层模型名应为文本"));
        }
        let mut endpoint = ep.to_owned();
        let mut alias = url_model
            .map(crate::catalog::path_model)
            .transpose()?
            .or_else(|| body["model"].as_str().map(str::to_owned));
        if estimate {
            endpoint = body["endpoint"].as_str().unwrap_or("chat").to_owned();
            body = body["request"].take();
        }
        if path == "/api/play" && body["request"].is_object() {
            if let Some(ep) = body["endpoint"]
                .as_str()
                .filter(|s| crate::search_tools::model(s).is_some() || *s == "compactResponses")
            {
                endpoint = ep.to_owned();
            }
            body = body["request"].take()
        }
        if !body.is_object() {
            return Err(Error::invalid("需要有效的请求体"));
        }
        if alias.is_none() {
            alias = body["model"].as_str().map(str::to_owned)
        }
        if let Some(name) = crate::search_tools::model(&endpoint) {
            if alias.as_deref().is_some_and(|v| v != name) {
                return Err(Error::invalid("工具与模型名不匹配"));
            }
            alias = Some(name.to_owned());
        }
        if endpoint == "mj" {
            match crate::jobs::vendors::submit(path) {
                Some("IMAGINE") if body["action"].is_null() || body["action"] == "IMAGINE" => {
                    body["action"] = json!("IMAGINE")
                }
                Some("CHANGE") if body["action"] != "IMAGINE" => (),
                None => (),
                _ => return Err(Error::invalid("任务动作与路径不匹配")),
            }
            if alias.is_none() {
                alias = Some("midjourney".into())
            }
        }
        let alias = alias.ok_or_else(|| Error::invalid("请选择模型"))?;
        if ep == "embedding"
            && url_model.is_some()
            && body.get("model").is_some_and(|v| v != alias.as_str())
        {
            return Err(Error::invalid("路径和请求体的向量模型名不一致"));
        }
        model_name(&alias)?;
        let stream = if url_model.is_some() && ep != "embedding" {
            path.ends_with(":streamGenerateContent")
        } else {
            flag(&body, "stream", false)?
        };
        let counting = matches!(
            endpoint.as_str(),
            "countMessages" | "countGenerate" | "countResponses"
        );
        if stream
            && !matches!(
                endpoint.as_str(),
                "chat" | "messages" | "responses" | "completion" | "generate"
            )
        {
            return Err(Error::invalid("该接口不支持流式请求"));
        }
        Ok(Self {
            endpoint,
            alias,
            body,
            files,
            stream,
            counting,
            input: 0,
            output: 0,
            chain: Chain::default(),
            vector: 0,
        })
    }
    pub fn prepare(&mut self, m: &mut V) -> Result<(String, i64)> {
        let ep = self.endpoint.as_str();
        let kind = match ep {
            "messages" | "generate" | "countMessages" | "countGenerate" => "chat",
            "countResponses" | "compactResponses" => "responses",
            "embedContent" | "batchEmbedContents" => "embedding",
            _ => ep,
        };
        if m["kind"] != kind && !(m["kind"] == "chat" && kind == "responses") {
            return Err(Error::new(400, "wrong_endpoint", "模型与请求接口不匹配"));
        }
        if crate::search_tools::model(ep).is_some() {
            return crate::search_tools::prepare(self, m);
        }
        if ep == "compactResponses" {
            crate::compaction::validate(&mut self.body, m)?;
        }
        if ep == "realtime" {
            if !matches!(m["rate"]["mode"].as_str(), Some("request" | "free")) {
                return Err(Error::invalid("实时会话仅支持免费或按会话计价"));
            }
            self.stream = true;
            self.input = 0;
            self.output = 0;
            return Ok((String::new(), 1));
        }
        if ep == "mj" {
            crate::jobs::vendors::check_mj(&self.body)?;
            self.input = 0;
            self.output = 0;
            return Ok((String::new(), 1));
        }
        if ep == "video" {
            let (spec, qty) = crate::video::validate(&self.body)?;
            m["rate"] = money::selection(&m["rate"], &spec, qty)?;
            self.input = 0;
            self.output = 0;
            return Ok((spec, qty));
        }
        if self.counting && m["tuning"]["allowCount"] != true {
            return Err(Error::new(403, "count_disabled", "模型未启用原生计数"));
        }
        let max = m["maxOutput"].as_i64().ok_or_else(Error::internal)?;
        let b = &self.body;
        if !matches!(ep, "image" | "imageEdit") {
            number(b, "n", 1, 1, 1)?;
        }
        let quantity = crate::media::quantity(ep, b, &m["rate"])?;
        for field in ["max_tokens", "max_completion_tokens", "max_output_tokens"] {
            if b.get(field).is_some() {
                number(b, field, max, 1, max)?;
            }
        }
        if b["tools"].as_array().is_some_and(|v| v.len() > 256) {
            return Err(Error::invalid("工具列表过长"));
        }
        self.output = match ep {
            "chat" | "messages" | "countMessages" => {
                let messages = b["messages"]
                    .as_array()
                    .filter(|m| (1..=4096).contains(&m.len()))
                    .ok_or_else(|| Error::invalid("messages 不能为空"))?;
                if messages.iter().any(|v| {
                    !matches!(
                        v["role"].as_str(),
                        Some("user" | "assistant" | "system" | "developer" | "function" | "tool")
                    )
                }) {
                    return Err(Error::invalid("无效的消息角色"));
                }
                if !b["max_tokens"].is_null() && !b["max_completion_tokens"].is_null() {
                    return Err(Error::invalid("请只指定一种输出上限"));
                }
                b["max_completion_tokens"]
                    .as_i64()
                    .or(b["max_tokens"].as_i64())
                    .unwrap_or(max)
            }
            "responses" | "countResponses" | "compactResponses" => {
                if b["input"].is_null() && b["previous_response_id"].is_null() {
                    return Err(Error::invalid("需要 input 或 previous_response_id"));
                }
                if b["background"] == true {
                    return Err(Error::invalid("请使用同步或流式响应"));
                }
                if !b["conversation"].is_null() || !b["prompt"].is_null() || has_foreign_resource(b)
                {
                    return Err(Error::new(
                        400,
                        "unbound_resource",
                        "请直接提供内容，不接受未绑定的上游资源",
                    ));
                }
                b["max_output_tokens"].as_i64().unwrap_or(max)
            }
            "completion" => {
                if b["prompt"].is_null() {
                    return Err(Error::invalid("需要 prompt"));
                }
                number(b, "best_of", 1, 1, 1)?;
                number(b, "max_tokens", max, 1, max)?
            }
            "generate" | "countGenerate" => {
                if b["contents"].as_array().is_none_or(Vec::is_empty)
                    && b["generateContentRequest"]["contents"]
                        .as_array()
                        .is_none_or(Vec::is_empty)
                {
                    return Err(Error::invalid("contents 不能为空"));
                }
                if !b["generationConfig"].is_null() && !b["generationConfig"].is_object() {
                    return Err(Error::invalid("无效的 generationConfig"));
                }
                number(&b["generationConfig"], "candidateCount", 1, 1, 1)?;
                number(&b["generationConfig"], "maxOutputTokens", max, 1, max)?
            }
            "embedding" | "speech" | "moderation" => {
                if b["input"].is_null() {
                    return Err(Error::invalid("需要 input"));
                }
                0
            }
            "image" | "imageEdit" => {
                if b["prompt"].as_str().is_none_or(|s| s.trim().is_empty()) {
                    return Err(Error::invalid("请填写图片提示词"));
                }
                0
            }
            "rerank" => {
                if !b["query"].is_string() || !b["documents"].is_array() {
                    return Err(Error::invalid("需要 query 和 documents"));
                }
                0
            }
            "transcription" | "translation" | "embedContent" | "batchEmbedContents" => 0,
            _ => return Err(Error::missing()),
        };
        if self.counting {
            self.output = 0;
            m["rate"] = json!({"mode":"free"})
        }
        if kind == "embedding" {
            self.vector = m["tuning"]["vectorSize"].as_i64().unwrap_or(0);
            if self.vector > 0 && b["dimensions"].as_i64().is_some_and(|d| d != self.vector) {
                return Err(Error::invalid("向量维度与模型设置不匹配"));
            }
        }
        if matches!(ep, "chat" | "completion") && flag(b, "store", false)? {
            return Err(Error::new(
                400,
                "storage_disabled",
                "请改用已开放续接的 Responses 模型",
            ));
        }
        self.input = b.to_string().len() as i64
            + 128
            + b["messages"].as_array().map_or(0, |v| v.len() as i64 * 12);
        if m["rate"]["mode"] == "metered" {
            m["rate"] = money::selection(&m["rate"], "", quantity)?;
            return Ok((String::new(), quantity));
        }
        if m["rate"]["mode"] == "variants" {
            let spec = format!(
                "{}:{}",
                b["size"].as_str().unwrap_or("auto"),
                b["quality"].as_str().unwrap_or("auto")
            );
            m["rate"] = money::selection(&m["rate"], &spec, quantity)?;
            return Ok((spec, quantity));
        }
        Ok((String::new(), 1))
    }
    pub fn bind(&mut self, db: &Store, key: &Access, m: &V, lanes: &mut Vec<Lane>) -> Result<()> {
        if self.endpoint == "mj" {
            return crate::jobs::vendors::bind_mj(db, key, self, lanes);
        }
        if !matches!(
            self.endpoint.as_str(),
            "responses" | "countResponses" | "compactResponses"
        ) {
            return Ok(());
        }
        let store = flag(&self.body, "store", false)?;
        let prev = self
            .body
            .get("previous_response_id")
            .filter(|p| !p.is_null());
        let hours = m["tuning"]["continuationHours"]
            .as_i64()
            .unwrap_or(0)
            .clamp(0, 720);
        if (hours == 0 && (store || prev.is_some())) || self.counting && store {
            return Err(Error::new(403, "storage_disabled", "该模型未开放会话续接"));
        }
        self.chain.hours = hours;
        if let Some(prev) = prev {
            let fail = || {
                Error::new(
                    404,
                    "response_not_found",
                    "续接标识已失效，请重新提供完整上下文",
                )
            };
            let prev = prev
                .as_str()
                .filter(|v| v.starts_with("resp_nice_") && v.len() <= 110)
                .ok_or_else(fail)?;
            let digest = sha(prev);
            let link=db.find("SELECT * FROM response_links WHERE digest=? AND key=? AND project=? AND model=? AND expires>? AND issued+?>?",params![digest,key.id,key.project,self.alias,now(),hours*3600000,now()])?.ok_or_else(fail)?;
            let ch = link["channel"].as_str().ok_or_else(fail)?;
            if db
                .setting(&format!("channel_epoch:{ch}"))?
                .as_i64()
                .unwrap_or(1)
                != link["epoch"]
            {
                return Err(fail());
            }
            lanes.retain(|l| {
                l.id == ch
                    && l.remote == link["upstream"]
                    && l.provider == "openai"
                    && l.dialect != "chat"
            });
            if lanes.len() != 1 {
                return Err(fail());
            }
            self.chain.previous = Some(prev.to_owned());
            self.chain.remote = Some(db.vault.open(
                link["origin"].as_str().ok_or_else(fail)?,
                &format!("response:{digest}"),
            )?);
            self.chain.history = link["context"].as_i64().unwrap_or_default();
            self.input += self.chain.history;
            if self.input > 100_000_000 {
                return Err(Error::invalid("会话过长"));
            }
        }
        if !self.counting && self.endpoint != "compactResponses" {
            self.body["store"] = json!(store)
        }
        if store {
            self.chain.handle = Some(id("resp_nice"))
        }
        Ok(())
    }
    pub fn required(&self) -> Vec<&'static str> {
        if self.endpoint == "realtime" {
            return vec!["audio", "stream"];
        }
        let b = &self.body;
        let mut required = vec![];
        let mut media = Media::default();
        media.visit(b);
        if self.stream {
            required.push("stream")
        }
        if media.tools
            || b["tools"].as_array().is_some_and(|v| !v.is_empty())
            || b["functions"].as_array().is_some_and(|v| !v.is_empty())
            || (!b["tool_choice"].is_null() && b["tool_choice"] != "none")
            || b["toolConfig"].is_object()
        {
            required.push("tools")
        }
        if media.vision || self.endpoint == "toolsSearch" && b["type"] == "image_to_image" {
            required.push("vision")
        }
        if media.audio
            || b["modalities"]
                .as_array()
                .is_some_and(|v| v.iter().any(|x| x == "audio"))
        {
            required.push("audio")
        }
        let gem = &b["generationConfig"];
        if b["response_format"]["type"]
            .as_str()
            .or_else(|| b["text"]["format"]["type"].as_str())
            .is_some_and(|v| v != "text")
            || gem["responseSchema"].is_object()
            || gem["responseJsonSchema"].is_object()
            || gem["responseMimeType"] == "application/json"
            || b["output_config"]["format"].is_object()
        {
            required.push("structured")
        }
        required
    }
    /// Estimate textual context only. The financial hold and TPM limit keep
    /// the separate, conservative byte upper bound in self.input.
    pub fn context_estimate(&self) -> i64 {
        if !matches!(
            self.endpoint.as_str(),
            "chat"
                | "messages"
                | "countMessages"
                | "responses"
                | "countResponses"
                | "compactResponses"
                | "completion"
                | "generate"
                | "countGenerate"
                | "embedding"
        ) {
            return self.input;
        }
        fn text_units(s: &str) -> i64 {
            // Thirds of a token. Avoid treating UTF-8 bytes or escaped JSON
            // strings as a tokenizer. Count punctuation and CJK separately.
            let units: i64 = s
                .chars()
                .map(|c| match c {
                    'a'..='z' | 'A'..='Z' | '0'..='9' | ' ' | '\t' => 1,
                    _ if c.is_ascii() => 2,
                    _ if c.len_utf8() == 4 => 6,
                    _ => 3,
                })
                .sum();
            (units + 2) / 3
        }
        fn estimate(v: &V) -> i64 {
            match v {
                V::Null => 0,
                V::String(s) => text_units(s),
                V::Array(a) => a.iter().map(estimate).sum::<i64>() + a.len() as i64,
                V::Object(o) => {
                    o.iter()
                        .map(|(k, v)| text_units(k) + estimate(v) + 1)
                        .sum::<i64>()
                        + 1
                }
                _ => 1,
            }
        }
        let tokens: i64 = [
            "messages",
            "prompt",
            "input",
            "instructions",
            "system",
            "systemInstruction",
            "tools",
            "functions",
            "response_format",
            "contents",
            "generateContentRequest",
            "tool_choice",
            "text",
            "toolConfig",
        ]
        .into_iter()
        .map(|k| estimate(&self.body[k]))
        .sum();
        (self.chain.history + tokens + 4).min(self.input)
    }
    pub fn exclusions(
        &self,
        lanes: &[Lane],
        required: &[&str],
    ) -> (HashMap<String, String>, Option<Error>) {
        let context = self.context_estimate();
        let mut checked = HashMap::new();
        let mut issue = None;
        let mut result = HashMap::new();
        for l in lanes {
            let ok = match self.endpoint.as_str() {
                "chat" => true,
                "realtime" => {
                    l.provider == "openai"
                        && l.profile.is_empty()
                        && l.tpm == 0
                        && !l.key.is_empty()
                }
                "messages" => {
                    l.provider == "anthropic"
                        || crate::bridge::mode(self, l) == crate::bridge::Mode::MessagesViaChat
                }
                "countMessages" => l.provider == "anthropic",
                "generate" | "countGenerate" | "embedContent" | "batchEmbedContents" => {
                    l.provider == "gemini"
                }
                "countResponses" | "compactResponses" => {
                    l.provider == "openai" && l.dialect != "chat"
                }
                ep if crate::search_tools::model(ep).is_some() => {
                    crate::search_tools::eligible(ep, l)
                }
                "mj" => l.provider == "openai" && l.profile == "mj",
                "video" => {
                    l.provider == "openai"
                        && ((self.body["resolution"] == "native" && l.profile == "fal-kling")
                            || (self.body["resolution"] != "native" && l.profile.is_empty()))
                }
                "embedding" => l.provider == "gemini" || l.provider == "openai",
                _ => l.provider == "openai",
            };
            let c = &l.constraints;
            let reason = if !ok {
                "上游协议不兼容"
            } else if let Err(e) = crate::adapter::external::check(l, self) {
                issue.get_or_insert(e);
                "请求无法完整转换"
            } else if l.profile == "openrouter" && !self.body["models"].is_null() {
                issue.get_or_insert_with(|| {
                    Error::invalid("请移除额外的 models 列表，由网关按当前模型名选择可用线路")
                });
                "该线路不支持上游模型回退"
            } else if (self.chain.handle.is_some() || self.chain.remote.is_some())
                && l.dialect == "chat"
            {
                "续接请求需要原生 Responses"
            } else if c["output"]
                .as_i64()
                .is_some_and(|n| n > 0 && self.output > n)
            {
                "输出超过线路上限"
            } else if c["context"]
                .as_i64()
                .is_some_and(|n| n > 0 && context + self.output > n)
            {
                "上下文超过线路上限"
            } else if c["exclude"].as_array().is_some_and(|arr| {
                arr.iter()
                    .any(|flag| flag.as_str().is_some_and(|s| required.contains(&s)))
            }) {
                "线路不支持所需能力"
            } else if !*checked
                .entry(crate::bridge::mode(self, l))
                .or_insert_with_key(|mode| match mode.validate(self) {
                    Ok(()) => true,
                    Err(e) => {
                        issue.get_or_insert(e);
                        false
                    }
                })
            {
                "请求无法完整转换"
            } else {
                ""
            };
            if !reason.is_empty() {
                result.insert(l.id.clone(), reason.into());
            }
        }
        (result, issue)
    }
    pub fn first_wait(&self, m: &V, count: usize) -> u64 {
        if !self.stream
            || self.endpoint != "chat"
            || count < 2
            || m["attempts"].as_u64().unwrap_or(1) < 2
        {
            return 0;
        }
        if self.body.as_object().is_some_and(|o| {
            o.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "model"
                        | "messages"
                        | "stream"
                        | "max_tokens"
                        | "max_completion_tokens"
                        | "temperature"
                        | "top_p"
                        | "stop"
                        | "seed"
                        | "frequency_penalty"
                        | "presence_penalty"
                        | "stream_options"
                        | "n"
                        | "user"
                )
            })
        }) {
            return 0;
        }
        if !self.body["messages"].as_array().is_some_and(|list| {
            list.iter().all(|v| {
                v["content"].is_string()
                    && v.as_object().is_some_and(|o| o.len() == 2)
                    && matches!(
                        v["role"].as_str(),
                        Some("user" | "system" | "assistant" | "developer")
                    )
            })
        }) {
            return 0;
        }
        m["tuning"]["firstContentMs"]
            .as_u64()
            .unwrap_or_default()
            .min(120000)
    }
    pub fn remember(
        &self,
        db: &Store,
        key: &Access,
        l: &Lane,
        remote: &str,
        out: &Outcome,
    ) -> Result<()> {
        let Some(handle) = self.chain.handle.as_ref() else {
            return Ok(());
        };
        let epoch = db
            .setting(&format!("channel_epoch:{}", l.id))?
            .as_i64()
            .unwrap_or(1);
        if epoch > l.version
            || db.setting(&format!("policy:{}", key.project))?["stateless"] == true
            || !db.exists(
                "SELECT 1 FROM keys WHERE id=? AND revoked IS NULL",
                [&key.id],
            )?
        {
            return Ok(());
        }
        let t = now();
        let digest = sha(handle);
        let sealed = db.vault.seal(remote, &format!("response:{digest}"))?;
        let context = out
            .usage
            .map(|u| u.total_in() + u.output)
            .unwrap_or(self.input + self.output)
            .min(100_000_000);
        db.execute("DELETE FROM response_links WHERE expires<=?", [t])?;
        db.execute(
            "INSERT INTO response_links VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            params![
                digest,
                sealed,
                key.project,
                key.id,
                self.alias,
                l.id,
                epoch,
                l.remote,
                context,
                t,
                t + self.chain.hours * 3600000
            ],
        )?;
        Ok(())
    }
}
fn has_foreign_resource(v: &V) -> bool {
    match v {
        V::Object(o) => {
            matches!(v["type"].as_str(), Some("item_reference" | "file_search"))
                || o.iter().any(|(k, x)| {
                    !x.is_null()
                        && matches!(
                            k.as_str(),
                            "file_id"
                                | "file_ids"
                                | "vector_store_ids"
                                | "container_id"
                                | "connector_id"
                                | "container"
                        )
                        || has_foreign_resource(x)
                })
        }
        V::Array(a) => a.iter().any(has_foreign_resource),
        _ => false,
    }
}
#[derive(Default)]
struct Media {
    vision: bool,
    audio: bool,
    tools: bool,
}
impl Media {
    fn visit(&mut self, v: &V) {
        match v {
            V::Object(o) => {
                let mime = v["inlineData"]["mimeType"]
                    .as_str()
                    .or_else(|| v["fileData"]["mimeType"].as_str())
                    .or_else(|| v["inline_data"]["mime_type"].as_str())
                    .or_else(|| v["file_data"]["mime_type"].as_str())
                    .unwrap_or("");
                let kind = v["type"].as_str();
                self.vision |= o.contains_key("image_url")
                    || matches!(kind, Some("image" | "input_image"))
                    || mime.starts_with("image/");
                self.audio |= o.contains_key("audio")
                    || o.contains_key("input_audio")
                    || kind == Some("input_audio")
                    || mime.starts_with("audio/");
                self.tools |= matches!(
                    kind,
                    Some("function_call" | "function_call_output" | "tool_use" | "tool_result")
                ) || o.contains_key("functionCall")
                    || o.contains_key("functionResponse")
                    || v["role"] == "tool"
                    || v["tool_calls"].as_array().is_some_and(|v| !v.is_empty());
                for (k, child) in o {
                    if !matches!(
                        k.as_str(),
                        "parameters"
                            | "schema"
                            | "input_schema"
                            | "responseSchema"
                            | "responseJsonSchema"
                            | "metadata"
                    ) {
                        self.visit(child)
                    }
                }
            }
            V::Array(a) => {
                for child in a {
                    self.visit(child)
                }
            }
            _ => {}
        }
    }
}
