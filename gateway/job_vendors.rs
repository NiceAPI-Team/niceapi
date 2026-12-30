//! Typed queue adapters. Provider IDs never serve as client capabilities.
use super::{Poll, Progress};
use crate::{
    access::Access,
    adapter,
    db::{Store, now},
    error::{Error, Result, choice, number, text},
    network::Network,
    request::Input,
    routing::Lane,
    server::App,
    video,
};
use reqwest::{RequestBuilder, header::HeaderValue};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::time::Duration;

pub const FAL: &str = "https://queue.fal.run";
const KLING: &str = "/fal-ai/kling-video/v2.6/pro/text-to-video";

pub fn submit(path: &str) -> Option<&'static str> {
    match path {
        "/mj/submit/imagine" | "/v1/mj/submit/imagine" => Some("IMAGINE"),
        "/mj/submit/change" | "/v1/mj/submit/change" => Some("CHANGE"),
        _ => None,
    }
}
pub fn fetch(path: &str) -> Option<&str> {
    let id = path
        .strip_prefix("/v1")
        .unwrap_or(path)
        .strip_prefix("/mj/task/")?
        .strip_suffix("/fetch")?;
    (!id.contains('/') && id.starts_with("job_")).then_some(id)
}
fn exact(v: &V, keys: &[&str]) -> Result<()> {
    if v.as_object()
        .is_none_or(|o| o.keys().any(|k| !keys.contains(&k.as_str())))
    {
        return Err(Error::invalid(
            "任务含不支持的字段，请移除额外参数或回调地址",
        ));
    }
    Ok(())
}
pub fn check_mj(v: &V) -> Result<()> {
    match choice(
        text(v, "action", 12)?,
        &["IMAGINE", "UPSCALE", "VARIATION", "REROLL"],
    )? {
        "IMAGINE" => {
            exact(v, &["model", "action", "prompt"])?;
            text(v, "prompt", 4000)?;
        }
        x => {
            exact(v, &["model", "action", "taskId", "index"])?;
            if !text(v, "taskId", 80)?.starts_with("job_") {
                return Err(Error::invalid("请使用原任务的网关任务号"));
            }
            if x != "REROLL" {
                if number(v, "index", 0, 1, 4)? == 0 {
                    return Err(Error::invalid("请指定第 1 至 4 张图"));
                }
            } else if !v["index"].is_null() && v["index"] != 0 {
                return Err(Error::invalid("重绘不接受图片序号"));
            }
        }
    }
    Ok(())
}
pub fn bind_mj(db: &Store, key: &Access, r: &mut Input, lanes: &mut Vec<Lane>) -> Result<()> {
    if r.body["action"] == "IMAGINE" {
        return Ok(());
    }
    let task = text(&r.body, "taskId", 80)?;
    let job = load(db, key, task)?;
    let cid = text(&job, "channel", 128)?;
    let up = text(&job, "upstream", 160)?;
    if job["model"] != r.alias
        || job["phase"] != "succeeded"
        || job["billing"] != "ok"
        || job["format"]["action"] == "UPSCALE"
        || job["expires"].as_i64().is_none_or(|v| v <= now())
        || video::epoch(db, cid)? != job["epoch"]
    {
        return Err(Error::new(
            409,
            "parent_changed",
            "原任务未完成、结果过期或原渠道发生变化",
        ));
    }
    lanes.retain(|l| l.id == cid && l.remote == up && l.profile == "mj");
    if lanes.is_empty() {
        return Err(Error::new(409, "parent_changed", "原任务的线路已不可用"));
    }
    let result = unseal(db, &job)?;
    r.chain.remote = Some(text(&result, "source", 192)?.to_owned());
    Ok(())
}
fn load(db: &Store, key: &Access, id: &str) -> Result<V> {
    db.find(
        &format!(
            "{} WHERE j.id=? AND r.key=? AND r.project=? AND r.endpoint='mj'",
            video::SQL
        ),
        params![id, key.id, key.project],
    )?
    .ok_or_else(Error::missing)
}
fn unseal(db: &Store, j: &V) -> Result<V> {
    let id = text(j, "id", 80)?;
    let clear = db
        .vault
        .open(text(j, "data", 32768)?, &format!("result:{id}"))?;
    crate::db::from_json(&clear)
}
pub fn mj_result(db: &Store, key: &Access, id: &str) -> Result<V> {
    let j = load(db, key, id)?;
    let status = match j["phase"].as_str() {
        Some("queued") => "SUBMITTED",
        Some("running") => "IN_PROGRESS",
        Some("succeeded") => "SUCCESS",
        Some("review") => "REVIEW",
        _ => "FAILURE",
    };
    let mut out = json!({"id":id,"status":status,"action":j["format"]["action"],"model":j["model"],"request_id":j["request"],
        "submitTime":j["created"],"billing":{"status":j["billing"],"charged":crate::money::usd(j["charged"].as_i64().unwrap_or_default())}});
    if status == "SUCCESS" {
        if j["expires"].as_i64().is_some_and(|t| t > now()) {
            out["imageUrl"] = unseal(db, &j)?["imageUrl"].clone();
            out["result_expires_at"] = json!(j["expires"].as_i64().unwrap_or_default() / 1000)
        } else {
            out["notice"] = json!("result_expired")
        }
    } else if !j["detail"].is_null() {
        out["notice"] = j["detail"].clone()
    }
    Ok(out)
}
pub fn kling_payload(b: &V) -> Result<V> {
    exact(
        b,
        &[
            "model",
            "content",
            "duration",
            "resolution",
            "generate_audio",
            "ratio",
        ],
    )?;
    let duration = number(b, "duration", 0, 5, 10)?;
    if !matches!(duration, 5 | 10)
        || b["resolution"] != "native"
        || b["content"]
            .as_array()
            .is_none_or(|a| a.len() != 1 || a[0]["type"] != "text")
    {
        return Err(Error::invalid(
            "可灵 2.6 需要 1 条文本提示词、5 或 10 秒时长及 native 规格",
        ));
    }
    let audio = b["generate_audio"]
        .as_bool()
        .ok_or_else(|| Error::invalid("请明确音轨开关"))?;
    let ratio = choice(
        b["ratio"].as_str().unwrap_or("16:9"),
        &["16:9", "9:16", "1:1"],
    )?;
    Ok(
        json!({"prompt":b["content"][0]["text"],"duration":duration.to_string(),"aspect_ratio":ratio,"generate_audio":audio}),
    )
}
fn sign(req: RequestBuilder, profile: &str, key: &str) -> Result<RequestBuilder> {
    let (k, v) = if profile == "mj" {
        ("mj-api-secret", key.to_string())
    } else {
        ("Authorization", format!("Key {key}"))
    };
    let mut h = HeaderValue::from_str(&v).map_err(|_| Error::invalid("任务渠道密钥无效"))?;
    h.set_sensitive(true);
    Ok(req.header(k, h))
}
pub fn build(net: &Network, r: &Input, l: &Lane) -> Result<RequestBuilder> {
    adapter::endpoint::Endpoint::bind(net, &l.provider, &l.base, &l.profile, &l.quota_project)?;
    adapter::endpoint::validate_lane(&l.profile, &r.endpoint, &l.remote)?;
    let (path, b) = if l.profile == "mj" {
        check_mj(&r.body)?;
        if r.body["action"] == "IMAGINE" {
            ("/submit/imagine", json!({"prompt":r.body["prompt"]}))
        } else {
            let parent = r
                .chain
                .remote
                .as_deref()
                .ok_or_else(|| Error::invalid("后续操作需先完成原任务"))?;
            let mut v = json!({"taskId":parent,"action":r.body["action"]});
            if r.body["action"] != "REROLL" {
                v["index"] = r.body["index"].clone()
            }
            ("/submit/change", v)
        }
    } else {
        (KLING, kling_payload(&r.body)?)
    };
    let req = net
        .client(&l.base)?
        .post(format!("{}{path}", l.base))
        .json(&b);
    sign(req, &l.profile, &l.key)
}
pub fn remote(profile: &str, b: &V) -> Result<String> {
    let id = match profile {
        "mj" if matches!(b["code"].as_i64(), Some(1 | 21)) => &b["result"],
        "mj" => return Err(adapter::invalid()),
        "fal-kling" => &b["request_id"],
        _ => return video::remote(b).map(str::to_owned),
    };
    let remote = video::remote(&json!({"id":id}))?.to_owned();
    if profile == "fal-kling" {
        // Accept only this model family. No URL from a response is ever followed.
        for prefix in ["/fal-ai/kling-video", KLING, "/fal-ai/kling-video/v2.6"] {
            let path = format!("{prefix}/requests/{remote}");
            if b["response_url"] == format!("{FAL}{path}")
                && b["status_url"] == format!("{FAL}{path}/status")
            {
                return Ok(path);
            }
        }
        return Err(adapter::invalid());
    }
    Ok(remote)
}
async fn request(app: &App, p: &Poll, path: &str) -> Result<V> {
    let req = app.net.client(&p.url)?.get(format!("{}{path}", p.url));
    let resp = sign(req, &p.driver, &p.key)?
        .timeout(Duration::from_secs(p.timeout))
        .send()
        .await
        .map_err(adapter::transport)?;
    if !resp.status().is_success() {
        return Err(adapter::status(resp.status().as_u16()));
    }
    serde_json::from_slice(&adapter::limited(resp, 256 * 1024).await?)
        .map_err(|_| adapter::invalid())
}
pub(super) async fn poll(app: &App, p: &Poll) -> Result<Progress> {
    let remote = p.remote.as_str();
    if p.driver == "mj" {
        let b = request(app, p, &format!("/task/{remote}/fetch")).await?;
        if b["id"] != remote {
            return Err(adapter::invalid());
        }
        return Ok(match b["status"].as_str() {
            Some("NOT_START" | "SUBMITTED" | "QUEUED") => Progress::Waiting("queued"),
            Some("IN_PROGRESS") => Progress::Waiting("running"),
            Some("FAILURE") => Progress::Done("failed", None),
            Some("SUCCESS") => {
                let url = b["imageUrl"]
                    .as_str()
                    .filter(|s| s.len() <= 8192 && video::https(s))
                    .ok_or_else(adapter::invalid)?;
                Progress::Done("succeeded", Some(json!({"source":remote,"imageUrl":url})))
            }
            _ => return Err(adapter::invalid()),
        });
    }
    if p.driver != "fal-kling" || p.url != FAL || !remote.starts_with("/fal-ai/kling-video/") {
        return Err(adapter::invalid());
    }
    let status = request(app, p, &format!("{remote}/status")).await?;
    if status
        .get("request_id")
        .is_some_and(|v| v.as_str() != remote.rsplit('/').next())
    {
        return Err(adapter::invalid());
    }
    Ok(match status["status"].as_str() {
        Some("IN_QUEUE") => Progress::Waiting("queued"),
        Some("IN_PROGRESS") => Progress::Waiting("running"),
        Some("FAILED") => Progress::Done("failed", None),
        Some("COMPLETED") if !status["error"].is_null() => Progress::Done("failed", None),
        Some("COMPLETED") => {
            let b = request(app, p, remote).await?;
            Progress::Done(
                "succeeded",
                Some(video::projection(
                    &json!({"content":{"video_url":b["video"]["url"]}}),
                )?),
            )
        }
        _ => return Err(adapter::invalid()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn kling_queue_has_an_exact_authority_and_fixed_generation_choices() {
        let path = "/fal-ai/kling-video/requests/abc-345";
        let mut q = json!({"request_id":"abc-345","response_url":format!("{FAL}{path}"),"status_url":format!("{FAL}{path}/status")});
        assert_eq!(remote("fal-kling", &q).unwrap(), path);
        q["status_url"] = json!("https://other.example/abc");
        assert!(remote("fal-kling", &q).is_err());
        let mut payload = json!({"content":[{"type":"text","text":"rain"}],"resolution":"native","duration":5,"generate_audio":false});
        assert_eq!(
            kling_payload(&payload).unwrap(),
            json!({"prompt":"rain","aspect_ratio":"16:9","duration":"5","generate_audio":false})
        );
        payload["duration"] = json!(6);
        assert!(kling_payload(&payload).is_err());
    }
}
