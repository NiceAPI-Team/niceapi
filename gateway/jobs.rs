//! Poll previously accepted tasks without replaying prompts or making another
//! reservation. The provider account is checked before and after network I/O.
use crate::{
    adapter,
    db::{Store, now},
    error::{Error, Result, text},
    ledger::{self, Outcome, Ticket},
    money::Usage,
    server::App,
    video,
};
use futures_util::{StreamExt, stream};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::time::Duration;
use zeroize::Zeroizing;
#[path = "job_vendors.rs"]
pub mod vendors;
const HOUR: i64 = 3_600_000;
struct Poll {
    driver: String,
    id: String,
    url: String,
    remote: Zeroizing<String>,
    key: Zeroizing<String>,
    timeout: u64,
}
fn current(db: &Store, j: &V) -> Result<bool> {
    let cid = text(j, "channel", 128)?;
    Ok(video::epoch(db,cid)?==j["epoch"]&&db.exists("SELECT 1 FROM channels WHERE id=? AND provider='openai' AND enabled=1 AND archived=0 AND secret!=''",[cid])?)
}
fn load(db: &Store, id: &str) -> Result<Option<V>> {
    db.find(
        &format!("{} WHERE j.id=? AND j.next IS NOT NULL", video::SQL),
        [id],
    )
}
fn settle(
    db: &Store,
    j: &V,
    phase: &str,
    detail: Option<&'static str>,
    result: Option<V>,
) -> Result<()> {
    let t = now();
    let handle = text(j, "id", 128)?;
    let data = result
        .as_ref()
        .map(|v| db.vault.seal(&v.to_string(), &format!("result:{handle}")))
        .transpose()?;
    let expiry = data.as_ref().map(|_| t + 24 * HOUR);
    let changed=db.execute("UPDATE video_tasks SET next=NULL,phase=?,updated=?,data=?,detail=?,expires=?,origin='' WHERE id=? AND next IS NOT NULL",params![phase,t,data,detail,expiry,handle])?;
    if changed == 0 {
        return Ok(());
    }
    let (status, code, reason) = match phase {
        "succeeded" => ("ok", 200, None),
        "cancelled" => ("cancelled", 499, Some("task_cancelled")),
        "expired" => ("failed", 502, Some("task_expired")),
        _ => ("failed", 502, Some("task_failed")),
    };
    let mut trail = j["trail"].as_array().cloned().unwrap_or_default();
    if let Some(last) = trail.last_mut()
        && last.is_object()
    {
        last["job"] = json!(handle);
        last["phase"] = json!(phase);
        last["jobElapsed"] = json!(t - j["created"].as_i64().unwrap_or(t));
        last["spec"] = j["format"].clone();
    }
    let ticket = Ticket {
        id: text(j, "request", 128)?.into(),
        ts: j["started"].as_i64().ok_or_else(Error::internal)?,
        reserved: j["reserved"].as_i64().ok_or_else(Error::internal)?,
        rate: j["rate"].clone(),
    };
    let usage = result
        .as_ref()
        .and_then(|r| r["usage"]["completion_tokens"].as_i64())
        .filter(|n| (0..=100_000_000).contains(n))
        .map(|output| Usage {
            output,
            ..Usage::default()
        });
    let mismatch = detail == Some("task_spec_changed");
    let wholesale = (!mismatch && !j["wholesale"].is_null()).then(|| j["wholesale"].clone());
    let out = Outcome {
        status,
        code,
        error: detail.or(reason),
        provider: Some("openai".into()),
        channel: Some(text(j, "channel", 128)?.into()),
        upstream: Some(text(j, "upstream", 160)?.into()),
        wholesale,
        usage,
        trail,
        force_review: phase == "review" || mismatch,
        ..Default::default()
    };
    ledger::complete(db, &ticket, &out)?;
    Ok(())
}
fn prepare(db: &Store, id: String) -> Result<Option<Poll>> {
    let Some(j) = load(db, &id)? else {
        return Ok(None);
    };
    let invalid = if !current(db, &j)? {
        Some("task_account_changed")
    } else if now() - j["created"].as_i64().unwrap_or(0) > 50 * HOUR {
        Some("task_timeout")
    } else {
        None
    };
    if let Some(reason) = invalid {
        settle(db, &j, "review", Some(reason), None)?;
        return Ok(None);
    }
    let cid = text(&j, "channel", 128)?;
    let ch = db.one("SELECT secret,url,timeout FROM channels WHERE id=?", [cid])?;
    let remote = Zeroizing::new(
        db.vault
            .open(text(&j, "origin", 1024)?, &format!("job:{id}"))?,
    );
    let key = Zeroizing::new(db.vault.open(text(&ch, "secret", 16384)?, cid)?);
    Ok(Some(Poll {
        driver: j["format"]["driver"].as_str().unwrap_or_default().into(),
        id,
        remote,
        url: text(&ch, "url", 500)?.into(),
        key,
        timeout: ch["timeout"].as_u64().unwrap_or(15).clamp(2, 15),
    }))
}
enum Progress {
    Waiting(&'static str),
    Done(&'static str, Option<V>),
}
async fn get(app: &App, p: &Poll) -> Result<Progress> {
    if !p.driver.is_empty() {
        return vendors::poll(app, p).await;
    }
    let url = format!("{}/contents/generations/tasks/{}", p.url, p.remote.as_str());
    let resp = adapter::authorized(app.net.client(&p.url)?.get(url), "openai", &p.key)
        .timeout(Duration::from_secs(p.timeout))
        .send()
        .await
        .map_err(adapter::transport)?;
    if resp.status() != 200 {
        return Err(adapter::status(resp.status().as_u16()));
    }
    let b: V = serde_json::from_slice(&adapter::limited(resp, 256 * 1024).await?)
        .map_err(|_| adapter::invalid())?;
    if video::remote(&b)? != p.remote.as_str() {
        return Err(adapter::invalid());
    }
    Ok(match b["status"].as_str() {
        Some("queued") => Progress::Waiting("queued"),
        Some("running") => Progress::Waiting("running"),
        Some("failed") => Progress::Done("failed", None),
        Some("expired") => Progress::Done("expired", None),
        Some("cancelled") => Progress::Done("cancelled", None),
        Some("succeeded") => Progress::Done("succeeded", Some(video::projection(&b)?)),
        _ => return Err(adapter::invalid()),
    })
}
fn finish(db: &Store, id: &str, r: Result<Progress>) -> Result<()> {
    let Some(j) = load(db, id)? else {
        return Ok(());
    };
    if !current(db, &j)? {
        return settle(db, &j, "review", Some("task_account_changed"), None);
    }
    let t = now();
    let (phase, failures, detail) = match r {
        Ok(Progress::Done(phase, result)) => {
            let mismatch = result.as_ref().is_some_and(|v| {
                ["duration", "resolution", "generate_audio"]
                    .iter()
                    .any(|&k| !v[k].is_null() && v[k] != j["format"][k])
            });
            return settle(
                db,
                &j,
                phase,
                mismatch.then_some("task_spec_changed"),
                result,
            );
        }
        Ok(Progress::Waiting(phase)) => (phase, 0, None),
        Err(e) => {
            let n = j["failures"].as_i64().unwrap_or(0) + 1;
            if n >= 10 {
                return settle(db, &j, "review", Some("task_poll_unresolved"), None);
            }
            (text(&j, "phase", 20)?, n, Some(e.code))
        }
    };
    let delay = if failures > 0 {
        (4000_i64 << failures).min(600000)
    } else {
        ((t - j["created"].as_i64().unwrap_or(t)) / 6).clamp(3000, 30000)
    };
    db.execute("UPDATE video_tasks SET phase=CASE WHEN phase='running' THEN phase ELSE ? END,updated=?,next=?,failures=?,detail=? WHERE id=? AND next IS NOT NULL",params![phase,t,t+delay,failures,detail,id])?;
    Ok(())
}
async fn poll(app: &App, id: String) -> Result<()> {
    let Some(p) = app.db.write(move |db| prepare(db, id)).await? else {
        return Ok(());
    };
    let result = get(app, &p).await;
    app.db.write(move |db| finish(db, &p.id, result)).await
}
async fn next(app: &App) -> Result<i64> {
    let now = now();
    app.db
        .call(move |db| {
            let poll = db.scalar(
                "SELECT coalesce(min(next),?1) FROM video_tasks WHERE next IS NOT NULL",
                [now + HOUR],
            )?;
            let expiry = db.scalar(
                "SELECT coalesce(min(expires),?1) FROM video_tasks WHERE expires IS NOT NULL",
                [now + HOUR],
            )?;
            Ok((poll.min(expiry) - now).clamp(0, HOUR))
        })
        .await
}
async fn tick(app: &App) -> Result<()> {
    let ids = app
        .db
        .write(|db| {
            let t = now();
            db.execute(
                "UPDATE video_tasks SET data=NULL,expires=NULL WHERE expires<=?",
                [t],
            )?;
            db.all(
                "SELECT id FROM video_tasks WHERE next<=? ORDER BY next LIMIT 4",
                [t],
            )
        })
        .await?;
    let failed = stream::iter(ids)
        .map(|row| async move { poll(app, text(&row, "id", 128)?.to_owned()).await })
        .buffer_unordered(4)
        .collect::<Vec<_>>()
        .await;
    for result in failed {
        result?;
    }
    Ok(())
}
pub async fn run(app: App) {
    loop {
        match next(&app).await {
            Ok(ms) => {
                if ms > 0 {
                    tokio::select! {
                        _=app.jobs.notified()=>continue,
                        _=tokio::time::sleep(Duration::from_millis(ms as u64))=>{}
                    }
                }
                if tick(&app).await.is_ok() {
                    continue;
                }
            }
            Err(e) => eprintln!("video schedule: {}", e.code),
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}
