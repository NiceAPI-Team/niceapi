//! Optional independent observations, never an input to routing or billing.
//! One administrator maps numeric Kuma monitors to already published services.
#[path = "status_external_source.rs"]
mod source;

use super::current;
use crate::{
    auth, catalog,
    crypto::sha,
    db::now,
    error::{Error, Result, choice, number, text},
    server::App,
};
use serde_json::{Value as V, json};
use std::collections::HashSet;
use tokio::sync::Semaphore;

static RUN: Semaphore = Semaphore::const_new(1);
const PERIOD: i64 = 300_000;
const EXPIRES: i64 = 900_000;
const CANDIDATE: i64 = 600_000;

// Never persist unselected rows, even for a successful one-time read.
#[derive(Default)]
pub(super) struct Staging {
    checked: i64,
    candidate: V,
}

fn exact(d: &V, keys: &[&str]) -> Result<()> {
    if d.as_object()
        .is_none_or(|o| o.keys().any(|k| !keys.contains(&k.as_str())))
    {
        return Err(Error::invalid(
            "站外观测仅接受指定字段，不能包含地址、名称、请求头或凭据",
        ));
    }
    Ok(())
}
fn attached(ext: &V, page: Option<&source::Page>) -> bool {
    ext["mode"] == "live" && page.is_some_and(|p| ext["source"] == p.fingerprint.as_str())
}
fn issue(ext: &V, page: Option<&source::Page>) -> Option<&'static str> {
    if ext["mode"] == "live" && !attached(ext, page) {
        return Some("source");
    }
    match ext["issue"].as_str() {
        None => None,
        Some("format") => Some("format"),
        Some("response") => Some("response"),
        _ => Some("network"),
    }
}

pub(super) fn admin(s: &V, t: i64) -> V {
    let ext = &s["external"];
    let page = source::configured();
    let issue = issue(ext, page.as_ref().ok());
    let items=ext["bindings"].as_array().into_iter().flatten().map(|item|json!({
        "model":item["model"],"monitor":item["monitor"],"view":sample_view(&item["sample"],issue.is_some(),t)
    })).collect::<Vec<_>>();
    json!({"mode":ext["mode"].as_str().unwrap_or("off"),"network":page.err().unwrap_or("ready"),
        "bindings":items,"checked":ext["checked"],"issue":issue,
        "nextAt":if issue==Some("source"){V::Null}else{ext["nextAt"].clone()}})
}

// A public service that is removed, relabelled or hidden must not silently
// acquire its former monitoring configuration when published later.
pub(super) fn prune(s: &mut V, services: &V, enabled: bool) {
    if s.get("external").is_none() {
        return;
    }
    let old = &s["services"];
    let map = s["external"]["bindings"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|binding| {
            enabled
                && s["enabled"] == true
                && services.as_array().is_some_and(|next| {
                    next.iter().any(|item| {
                        item["model"] == binding["model"]
                            && old.as_array().is_some_and(|a| a.contains(item))
                    })
                })
        })
        .cloned()
        .collect::<Vec<_>>();
    if map.is_empty() {
        s["external"] = V::Null
    } else {
        s["external"]["bindings"] = json!(map)
    }
}

fn sanitized(data: &V, t: i64) -> Result<V> {
    if data.is_null() {
        return Ok(V::Null);
    }
    exact(data, &["at", "ratio", "status"])?;
    let at = number(data, "at", 0, source::SINCE, t + source::SKEW)?;
    let status = number(data, "status", -1, 0, 3)?;
    let ratio = match &data["ratio"] {
        V::Null => None,
        v => Some(
            v.as_f64()
                .filter(|n| (0.0..=1.0).contains(n))
                .ok_or_else(|| Error::invalid("24 小时可用率需要在 0 到 1 之间"))?,
        ),
    };
    Ok(json!({"at":at,"status":status,"ratio":ratio}))
}

pub(super) fn configure(app: &App, actor: &str, s: &mut V, c: &V, t: i64) -> Result<()> {
    let mode = choice(text(c, "mode", 12)?, &["off", "live", "offline"])?;
    if mode == "off" {
        exact(c, &["action", "mode"])?;
        s["external"] = V::Null;
        return Ok(());
    }
    if s["enabled"] != true {
        return Err(Error::invalid("请先发布本站状态页和展示的服务"));
    }
    let mut ext = json!({"mode":mode,"checked":t,"failures":0});
    let candidate = if mode == "live" {
        exact(c, &["action", "mode", "bindings", "probe"])?;
        if app.cfg.demo {
            return Err(Error::forbidden());
        }
        let page =
            source::configured().map_err(|_| Error::invalid("部署环境未配置有效的公开状态页"))?;
        let data = app.status.1.lock().unwrap_or_else(|p| p.into_inner());
        let v = &data.candidate;
        let at = v["at"].as_i64().unwrap_or_default();
        if v["actor"] != actor
            || v["version"] != s["version"]
            || v["source"] != page.fingerprint.as_str()
            || v["probe"] != text(c, "probe", 64)?
            || !(0..CANDIDATE).contains(&(t - at))
        {
            return Err(Error::new(
                409,
                "probe_expired",
                "本次读取已失效，请重新读取后映射",
            ));
        }
        ext["source"] = json!(page.fingerprint);
        ext["checked"] = json!(at);
        ext["nextAt"] = json!((at + PERIOD).max(t));
        Some(v["samples"].clone())
    } else {
        exact(c, &["action", "mode", "bindings"])?;
        None
    };
    let items = c["bindings"]
        .as_array()
        .filter(|a| (1..=24).contains(&a.len()))
        .ok_or_else(|| Error::invalid("请选择 1 至 24 项已公开的服务"))?;
    let services = s["services"].as_array().ok_or_else(Error::internal)?;
    let mut models = HashSet::new();
    let mut ids = HashSet::new();
    let mut mapped = Vec::new();
    for row in items {
        let model = text(row, "model", 160)?;
        let monitor = row["monitor"]
            .as_str()
            .filter(|s| source::valid_id(s))
            .ok_or_else(|| Error::invalid("监控编号无效"))?;
        if !services.iter().any(|v| v["model"] == model)
            || !models.insert(model)
            || !ids.insert(monitor)
        {
            return Err(Error::invalid("每个公开服务和监控项只能映射一次"));
        }
        let sample = if let Some(v) = candidate.as_ref() {
            exact(row, &["model", "monitor"])?;
            v.get(monitor)
                .cloned()
                .ok_or_else(|| Error::invalid("监控项不在本次读取结果中"))?
        } else {
            exact(row, &["model", "monitor", "sample"])?;
            sanitized(row.get("sample").ok_or_else(Error::missing)?, t)?
        };
        mapped.push(json!({"model":model,"monitor":monitor,"sample":sample}));
    }
    ext["bindings"] = json!(mapped);
    s["external"] = ext;
    Ok(())
}

// Make a new public object from bounded scalar values only. Never flatten the
// private binding or source response into status.json.
fn sample_view(sample: &V, failed: bool, t: i64) -> V {
    let at = sample["at"]
        .as_i64()
        .filter(|n| (source::SINCE..=t + source::SKEW).contains(n));
    let status = match sample["status"].as_u64() {
        Some(0) => "down",
        Some(1) => "up",
        Some(2) => "pending",
        Some(3) => "maintenance",
        _ => "unavailable",
    };
    let state = match at {
        Some(_) if failed => "unavailable",
        Some(n) if t - n > EXPIRES => "stale",
        Some(_) => status,
        None => "unavailable",
    };
    let uptime = sample["ratio"]
        .as_f64()
        .filter(|n| !matches!(state, "stale" | "unavailable") && (0.0..=1.0).contains(n))
        .map(|n| (n * 10_000.0).round() / 100.0);
    json!({"state":state,"observedAt":at,"uptime24":uptime})
}

pub(super) fn views(s: &V, t: i64) -> Option<V> {
    let ext = &s["external"];
    let mode = match ext["mode"].as_str()? {
        "live" => "live",
        "offline" => "offline",
        _ => return None,
    };
    let failed = issue(ext, source::configured().ok().as_ref()).is_some();
    let items = ext["bindings"].as_array()?;
    let mut views = json!({});
    for service in s["services"].as_array()? {
        let model = service["model"].as_str()?;
        let mut view = if let Some(entry) = items.iter().find(|b| b["model"] == model) {
            sample_view(&entry["sample"], failed, t)
        } else {
            json!({"state":"unconfigured","observedAt":null,"uptime24":null})
        };
        view["mode"] = json!(mode);
        views[model] = view;
    }
    Some(views)
}

pub async fn check(app: &App, hash: String, csrf: String, d: V) -> Result<V> {
    let (actor, version) = app
        .db
        .call(move |db| {
            let auth = auth::require(db, &hash, Some(&csrf))?;
            auth.admin()?;
            exact(&d, &["version"])?;
            let s = current(db)?;
            catalog::revision(&s, &d)?;
            if s["enabled"] != true {
                return Err(Error::invalid("请先发布本站状态页"));
            }
            Ok((auth.name, s["version"].clone()))
        })
        .await?;
    if app.cfg.demo {
        return Err(Error::forbidden());
    }
    let page =
        source::configured().map_err(|_| Error::invalid("部署环境未配置有效的公开状态页"))?;
    let _permit = RUN
        .try_acquire()
        .map_err(|_| Error::new(429, "probe_busy", "站外观测正在更新"))?;
    {
        let mut stage = app.status.1.lock().unwrap_or_else(|p| p.into_inner());
        let t = now();
        if t - stage.checked < 60_000 {
            return Err(Error::new(
                429,
                "probe_cooldown",
                "一分钟内只能读取一次，请稍后重试",
            ));
        }
        stage.checked = t;
        stage.candidate = V::Null;
    }
    let data = page.load(&app.net).await;
    let issue = data.as_ref().err().copied();
    let by = actor.clone();
    app.db
        .write(move |db| db.audit(&by, "status.probe", "status-page", json!({"issue":issue})))
        .await?;
    let samples = data.map_err(|code| {
        Error::new(
            502,
            "probe_unavailable",
            match code {
                "format" => "站外响应字段无效或超出大小限制",
                "response" => "公开心跳接口暂时不可用",
                _ => "无法连接公开心跳接口，请检查部署地址与网络",
            },
        )
    })?;
    let at = now();
    let probe = sha(&json!([at, version, samples]).to_string());
    app.status
        .1
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .candidate = json!({
        "actor":actor,"version":version,"source":page.fingerprint,"at":at,"samples":samples,"probe":probe
    });
    Ok(json!({"probe":probe,"samples":samples,"at":at}))
}

fn update(ext: &mut V, result: std::result::Result<V, &'static str>, t: i64) -> Result<()> {
    let failures = match result {
        Ok(data) => {
            for binding in ext["bindings"].as_array_mut().ok_or_else(Error::internal)? {
                let id = binding["monitor"].as_str().ok_or_else(Error::internal)?;
                binding["sample"] = data[id].clone();
            }
            ext["issue"] = V::Null;
            0
        }
        Err(code) => {
            ext["issue"] = json!(code);
            ext["failures"].as_i64().unwrap_or_default().clamp(0, 8) + 1
        }
    };
    ext["failures"] = json!(failures);
    ext["checked"] = json!(t);
    ext["nextAt"] = json!(t + (PERIOD * (1_i64 << failures)).min(1_800_000));
    Ok(())
}

/// Called from the existing inventory loop. No background task is created.
pub async fn due(app: &App) -> Result<()> {
    if app.cfg.demo {
        return Ok(());
    }
    let Ok(page) = source::configured() else {
        return Ok(());
    };
    let Ok(_permit) = RUN.try_acquire() else {
        return Ok(());
    };
    let id = page.fingerprint.clone();
    let next = app
        .db
        .call(move |db| {
            let s = current(db)?;
            let e = &s["external"];
            Ok((s["enabled"] == true
                && e["mode"] == "live"
                && e["source"] == id.as_str()
                && e["bindings"].as_array().is_some_and(|a| !a.is_empty())
                && e["nextAt"].as_i64().is_some_and(|n| n <= now()))
            .then(|| s["version"].clone()))
        })
        .await?;
    let Some(version) = next else { return Ok(()) };
    let result = page.load(&app.net).await;
    let a = app.clone();
    app.db
        .write(move |db| {
            let mut s = current(db)?;
            if s["version"] != version
                || s["enabled"] != true
                || !attached(&s["external"], Some(&page))
            {
                return Ok(());
            }
            let ext = &mut s["external"];
            let previous = ext["issue"].clone();
            update(ext, result, now())?;
            if previous != ext["issue"] {
                db.audit(
                    "system",
                    "status.sync",
                    "status-page",
                    json!({"issue":ext["issue"]}),
                )?;
            }
            db.set("statusPage", &s)?;
            *a.status.0.lock().unwrap_or_else(|p| p.into_inner()) = None;
            Ok(())
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn independent_status_never_projects_bindings_or_stale_percentages() {
        let t = 1_735_689_600_000;
        let fresh =
            json!({"at":t,"status":1,"ratio":0.98765,"name":"private provider","monitor":"99"});
        assert_eq!(
            sample_view(&fresh, false, t),
            json!({"state":"up","observedAt":t,"uptime24":98.77})
        );
        for (failed, at, state) in [(true, t, "unavailable"), (false, t + EXPIRES + 1, "stale")] {
            let view = sample_view(&fresh, failed, at);
            assert_eq!(view["state"], state);
            assert!(view["uptime24"].is_null());
            assert_eq!(view["observedAt"], t)
        }
        assert!(sanitized(&fresh, t).is_err());
        assert!(sanitized(&json!({"at":t,"ratio":2.0,"status":1}), t).is_err());
        assert!(sanitized(&json!({"at":t,"ratio":0,"status":-1}), t).is_err());
        assert_eq!(sample_view(&V::Null, false, t)["state"], "unavailable");
    }

    #[test]
    fn scheduled_refresh_keeps_only_selected_numbers_and_backs_off_on_failure() {
        let t = 1_735_689_600_000;
        let mut ext =
            json!({"mode":"live","bindings":[{"model":"private","monitor":"77","sample":null}]});
        let snapshot =
            json!({"77":{"at":t,"status":2,"ratio":0.1234},"88":{"at":t,"status":1,"ratio":1}});
        update(&mut ext, Ok(snapshot), t).unwrap();
        assert_eq!(ext["nextAt"], t + PERIOD);
        assert_eq!(ext["bindings"][0]["sample"]["status"], 2);
        assert!(!ext.to_string().contains("\"88\""));
        assert_eq!(issue(&ext, None), Some("source"));
        for _ in 0..5 {
            update(&mut ext, Err("network"), t).unwrap()
        }
        assert_eq!(ext["nextAt"], t + 1_800_000);
        assert_eq!(ext["bindings"][0]["sample"]["status"], 2);
        assert_eq!(ext["issue"], "network");
        update(&mut ext, Ok(json!({})), t).unwrap();
        assert!(ext["issue"].is_null());
        assert!(ext["bindings"][0]["sample"].is_null());
        assert_eq!(ext["nextAt"], t + PERIOD);
        assert_eq!(ext["failures"], 0);
    }
}
