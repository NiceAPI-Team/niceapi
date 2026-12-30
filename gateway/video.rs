//! Native async video tasks. Return a gateway handle, keep the provider ID
//! sealed and keep the price reservation open until a terminal response.
use crate::{
    access::Access,
    adapter,
    admission::Plan,
    crypto::id,
    db::{Store, now},
    error::{Error, Result, choice, flag, number, text},
    ledger::Outcome,
    money::usd,
    server::Query,
};
use regex::Regex;
use rusqlite::params;
use serde_json::{Value as V, json};
use std::sync::LazyLock;

pub const PATHS: [&str; 3] = [
    "/v1/video/tasks",
    "/v1/contents/generations/tasks",
    "/api/v3/contents/generations/tasks",
];
pub const SQL: &str = "SELECT j.*,j.spec AS 'format:json',r.model,r.key,r.project,r.started,r.channel,r.upstream,r.rate AS 'rate:json',r.wholesale AS 'wholesale:json',r.trail AS 'trail:json',r.hold,r.reserved,r.charged,r.status billing,r.price FROM video_tasks j JOIN requests r ON r.id=j.request";
const PHASES: [&str; 7] = [
    "queued",
    "running",
    "succeeded",
    "expired",
    "failed",
    "cancelled",
    "review",
];
pub fn suffix(path: &str) -> Option<&str> {
    PATHS.iter().find_map(|p| {
        let tail = path.strip_prefix(p)?;
        if tail.is_empty() {
            Some("")
        } else {
            tail.strip_prefix('/')
        }
    })
}
fn subset(v: &V, keys: &[&str]) -> Result<()> {
    if !v
        .as_object()
        .is_some_and(|o| o.keys().all(|k| keys.contains(&k.as_str())))
    {
        return Err(Error::invalid(
            "不支持该视频参数，请移除异步回调、草稿或扩展参数",
        ));
    }
    Ok(())
}
pub(crate) fn https(url: &str) -> bool {
    url::Url::parse(url)
        .is_ok_and(|u| u.scheme() == "https" && u.username().is_empty() && u.password().is_none())
}
pub fn validate(b: &V) -> Result<(String, i64)> {
    subset(
        b,
        &[
            "model",
            "content",
            "duration",
            "resolution",
            "ratio",
            "seed",
            "generate_audio",
            "watermark",
            "return_last_frame",
            "camera_fixed",
            "execution_expires_after",
            "safety_identifier",
        ],
    )?;
    let list = b["content"]
        .as_array()
        .filter(|v| (1..=25).contains(&v.len()))
        .ok_or_else(|| Error::invalid("视频任务需要 1 至 25 项输入内容"))?;
    let mut prompt = false;
    for part in list {
        let kind = choice(
            text(part, "type", 20)?,
            &["text", "image_url", "video_url", "audio_url"],
        )?;
        if kind == "text" {
            subset(part, &["type", "text"])?;
            static PARAMETERS: LazyLock<Regex> =
                LazyLock::new(|| Regex::new(r"--\s*[a-zA-Z]").unwrap());
            let msg = part["text"]
                .as_str()
                .filter(|s| {
                    !s.trim().is_empty()
                        && s.chars().count() <= 20_000
                        && !s
                            .chars()
                            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
                })
                .ok_or_else(|| Error::invalid("请提供有效的视频提示词"))?;
            if prompt || PARAMETERS.is_match(msg) {
                return Err(Error::invalid("请使用一段提示词，视频规格需单独提供"));
            }
            prompt = true;
        } else {
            subset(part, &["type", kind, "role"])?;
            subset(&part[kind], &["url"])?;
            if !part["role"].is_null() {
                choice(
                    text(part, "role", 30)?,
                    &[
                        "first_frame",
                        "last_frame",
                        "reference_image",
                        "reference_video",
                        "reference_audio",
                    ],
                )?;
            }
            if !https(text(&part[kind], "url", 4096)?) {
                return Err(Error::invalid("参考素材需使用不含账号的 HTTPS 链接"));
            }
        }
    }
    let duration = number(b, "duration", 0, 4, 30)?;
    if duration < 4 {
        return Err(Error::invalid("请明确指定视频时长"));
    }
    let resolution = choice(
        text(b, "resolution", 8)?,
        &["480p", "720p", "1080p", "4k", "native"],
    )?;
    if resolution == "native" {
        crate::jobs::vendors::kling_payload(b)?;
    }
    let audio = b["generate_audio"]
        .as_bool()
        .ok_or_else(|| Error::invalid("请明确指定是否生成音频"))?;
    for k in ["camera_fixed", "return_last_frame", "watermark"] {
        flag(b, k, false)?;
    }
    if !b["seed"].is_null() {
        number(b, "seed", 0, -1, 4294967295)?;
    }
    if !b["ratio"].is_null() {
        choice(
            text(b, "ratio", 12)?,
            &["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"],
        )?;
    }
    if !b["execution_expires_after"].is_null() {
        number(b, "execution_expires_after", 3600, 3600, 172800)?;
    }
    if !b["safety_identifier"].is_null() {
        text(b, "safety_identifier", 64)?;
    }
    Ok((
        format!("{resolution}:{}", if audio { "audio" } else { "silent" }),
        duration,
    ))
}
pub fn remote(v: &V) -> Result<&str> {
    if !v["error"].is_null() {
        return Err(adapter::invalid());
    }
    v["id"]
        .as_str()
        .filter(|s| {
            (1..=192).contains(&s.len())
                && s.as_bytes()[0].is_ascii_alphanumeric()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
        .ok_or_else(adapter::invalid)
}
pub fn epoch(db: &Store, cid: &str) -> Result<i64> {
    Ok(db
        .setting(&format!("channel_epoch:{cid}"))?
        .as_i64()
        .unwrap_or(1))
}
pub fn accept(db: &Store, p: &Plan, index: usize, task: &str, out: &Outcome) -> Result<V> {
    let channel = &p.lanes[index];
    let key = id("job");
    let at = now();
    let b = &p.request.body;
    let spec = if channel.profile == "mj" {
        json!({"driver":"mj","action":b["action"]})
    } else {
        json!({"driver":channel.profile,"duration":b["duration"],"resolution":b["resolution"],"generate_audio":b["generate_audio"]})
    };
    let secret = db.vault.seal(task, &format!("job:{key}"))?;
    let n=db.execute("UPDATE requests SET provider=?,channel=?,upstream=?,wholesale=?,trail=?,http=200 WHERE id=? AND status='pending'",params![channel.provider,channel.id,channel.remote,channel.cost.as_ref().map(V::to_string),json!(out.trail).to_string(),p.ticket.id])?;
    if n != 1 {
        return Err(Error::conflict());
    }
    db.execute("INSERT INTO video_tasks(id,request,phase,epoch,origin,spec,created,updated,next) VALUES(?,?,'queued',?,?,?,?,?,?)",
        params![key,p.ticket.id,epoch(db,&channel.id)?.min(channel.version),secret,spec.to_string(),at,at,at+3000])?;
    Ok(json!({"status":"pending","charged":0,"id":key}))
}
pub fn projection(data: &V) -> Result<V> {
    let mut out = json!({"content":{}});
    for key in ["video_url", "last_frame_url"] {
        if let Some(url) = data["content"][key]
            .as_str()
            .filter(|u| u.len() <= 8192 && https(u))
        {
            out["content"][key] = json!(url)
        }
    }
    if !out["content"]["video_url"].is_string() {
        return Err(adapter::invalid());
    }
    for k in ["duration", "seed", "frames", "framespersecond"] {
        if let Some(n) = data[k]
            .as_i64()
            .filter(|v| (-9007199254740991..=9007199254740991).contains(v))
        {
            out[k] = json!(n)
        }
    }
    if let Some(audio) = data["generate_audio"].as_bool() {
        out["generate_audio"] = json!(audio)
    }
    if let Some(res) = data["resolution"]
        .as_str()
        .filter(|s| matches!(*s, "480p" | "720p" | "1080p" | "4k"))
    {
        out["resolution"] = json!(res)
    }
    if let Some(ratio) = data["ratio"].as_str()
        && let Some((w, h)) = ratio.split_once(':')
        && [w, h]
            .iter()
            .all(|v| (1..=2).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_digit()))
    {
        out["ratio"] = json!(ratio)
    }
    for k in ["completion_tokens", "total_tokens"] {
        if let Some(n) = data["usage"][k]
            .as_i64()
            .filter(|n| (0..=9007199254740991).contains(n))
        {
            out["usage"][k] = json!(n)
        }
    }
    Ok(out)
}
fn summary(db: &Store, job: &V, result: bool) -> Result<V> {
    let n = |k: &str| job[k].as_i64().unwrap_or(0);
    let mut state = json!({"id":job["id"],"model":job["model"],"status":job["phase"],"created_at":n("created")/1000,"updated_at":n("updated")/1000,"request_id":job["request"],"billing":{"status":job["billing"],"currency":"USD","reserved":usd(n("reserved")),"held":usd(n("hold")),"charged":usd(n("charged")),"version":job["price"]}});
    for k in ["duration", "resolution", "generate_audio"] {
        state[k] = job["format"][k].clone()
    }
    if !job["detail"].is_null() {
        state["notice"] = job["detail"].clone()
    }
    if !job["next"].is_null() {
        state["poll_after_ms"] = json!((n("next") - now()).max(500))
    }
    if result
        && let Some(data) = job["data"].as_str()
        && n("expires") > now()
    {
        let clear = db
            .vault
            .open(data, &format!("result:{}", text(job, "id", 128)?))?;
        let value = crate::db::from_json(&clear)?;
        for (k, v) in projection(&value)?
            .as_object()
            .ok_or_else(Error::internal)?
        {
            state[k] = v.clone()
        }
        state["result_expires_at"] = json!(n("expires") / 1000);
    } else if result && job["phase"] == "succeeded" {
        state["notice"] = json!("result_expired")
    }
    Ok(state)
}
pub fn list(db: &Store, k: &Access, handle: &str, q: &Query) -> Result<V> {
    if !handle.is_empty() {
        let job = db
            .find(
                &format!("{SQL} WHERE j.id=? AND r.key=? AND r.project=? AND r.endpoint='video'"),
                params![handle, k.id, k.project],
            )?
            .ok_or_else(Error::missing)?;
        return summary(db, &job, true);
    }
    let param = |key: &str, initial: i64, max: i64| -> Result<i64> {
        q.get(key)
            .map(|x| {
                x.parse::<i64>()
                    .ok()
                    .filter(|v| (1..=max).contains(v))
                    .ok_or_else(|| Error::invalid("任务分页范围无效"))
            })
            .unwrap_or(Ok(initial))
    };
    let size = param("page_size", 20, 100)?;
    let page = param("page_num", 1, 100000)?;
    let phase = q
        .get("filter.status")
        .map(String::as_str)
        .filter(|v| !v.is_empty());
    if let Some(x) = phase {
        choice(x, &PHASES)?;
    }
    let scope =
        " WHERE r.endpoint='video' AND r.key=?1 AND r.project=?2 AND (?3 IS NULL OR j.phase=?3)";
    let total = db.scalar(
        &format!("SELECT count(*) FROM video_tasks j JOIN requests r ON r.id=j.request{scope}"),
        params![k.id, k.project, phase],
    )?;
    let jobs = db.all(
        &format!("{SQL}{scope} ORDER BY j.created DESC,j.id DESC LIMIT ?4 OFFSET ?5"),
        params![k.id, k.project, phase, size, (page - 1) * size],
    )?;
    let items = jobs
        .iter()
        .map(|j| summary(db, j, false))
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"total":total,"items":items}))
}
