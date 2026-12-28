//! Runtime signals use the same route preview as the operator's simulator.
//! Public metrics can only label counts with a fixed vocabulary.
use crate::{
    api, catalog,
    db::{Store, boundary, now},
    error::{Result, text},
    plans,
    server::App,
};
use axum::response::{IntoResponse, Response};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::fmt::Write;
const DAY: i64 = 86_400_000;
fn n(v: &V, k: &str) -> i64 {
    v[k].as_i64().unwrap_or_default()
}
fn s<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn nearing(limit: i64, used: i64) -> bool {
    limit > 0 && i128::from(used) * 100 >= i128::from(limit) * 85
}
pub fn signals(db: &Store, app: &App, at: i64) -> Result<Vec<V>> {
    let mut alerts = Vec::new();
    let mut add = |level: &str,
                   code: &str,
                   title: String,
                   hint: &str,
                   action: &str,
                   value: &str,
                   subject: V| {
        alerts.push(json!({"level":level,"code":code,"title":title,"hint":hint,"action":action,"value":value,"subject":subject}));
    };
    let pending = db.scalar("SELECT count(*) FROM requests WHERE status='review'", [])?;
    if pending > 0 {
        add(
            "warn",
            "review",
            format!("{pending} 笔用量待核对"),
            "请核实上游的实际用量，再确认费用或释放预留。",
            "review-list",
            "",
            json!(""),
        )
    }
    let paid = db.scalar("SELECT count(*) FROM deposits WHERE status='review'", [])?;
    if paid > 0 {
        add(
            "bad",
            "checkout_review",
            format!("{paid} 笔支付待核对"),
            "项目已停用、已过期或余额达到上限。请核对已支付的原订单。",
            "deposits",
            "",
            json!(""),
        )
    }
    for r in db.all("SELECT m.id,m.model,c.name,m.failures,m.enabled,m.reason FROM monitors m JOIN channels c ON c.id=m.channel WHERE (m.enabled=1 AND m.failures>=2) OR (m.enabled=0 AND m.reason IN ('overrun','interrupted','reconfirm'))",[])?{
        let id=s(&r,"id");
        let label=format!("{} · {}",s(&r,"model"),s(&r,"name"));
        if r["enabled"]==1{add("warn","monitor_failed",format!("{label} 连续 {} 次实测失败",n(&r,"failures")),"检查服务能力、超时、凭据与额度。","lane-monitor",id,json!(id))}
        else{add(if r["reason"]=="overrun"{"bad"}else{"warn"},"monitor_paused",format!("{label} 实测已暂停"),"请重新核对配置、上游用量与采购价，确认后再启用。","lane-monitor",id,json!(id))}
    }
    let health = app.routes.health();
    for c in db.all("SELECT c.id,c.name,c.parallel,i.failures,i.added,i.removed FROM channels c LEFT JOIN inventory i ON i.channel=c.id WHERE c.enabled=1 AND c.archived=0",[])?{
        let id=s(&c,"id");
        let name=s(&c,"name");
        let h=&health[id];
        if n(&c,"failures")>=2{add("warn","inventory_failure",format!("{name} 连续 {} 次无法读取目录",n(&c,"failures")),"检查账号权限、服务地址和协议兼容性。推理请求不受目录同步影响。","inventory",id,json!(id))}
        if n(&c,"added")+n(&c,"removed")>0{add("neutral","inventory_change",format!("{name} 的模型目录有变化"),&format!("新增 {} 项，缺少 {} 项。不会自动发布或改价。",n(&c,"added"),n(&c,"removed")),"inventory",id,json!(id))}
        if matches!(s(h,"state"),"cooling"|"probe"){add("bad","cooling",format!("{name} 暂停接单"),"请检查上游的认证、限额和超时。冷却结束后，首个成功请求会恢复线路。","edit-channel",id,json!(id))}
        if n(h,"inFlight")>=n(&c,"parallel"){add("warn","busy",format!("{name} 并发已满"),"检查长时间未完成的请求，或配置备用渠道。","edit-channel",id,json!(id))}
    }
    for m in catalog::models(db)? {
        if m["enabled"] != true {
            continue;
        }
        let name = text(&m, "name", 160)?;
        let stream = matches!(s(&m, "kind"), "chat" | "completion" | "responses");
        let preview = api::simulate(db, app, &json!({"model":name,"stream":stream}))?;
        if preview["selected"].is_null() {
            add(
                "bad",
                "offline",
                format!("{name} 暂无可用线路"),
                "核对渠道、并发限制和路由目标。使用预演查看每条线路不可用的原因。",
                "simulate",
                name,
                json!(name),
            )
        }
        if let Some(rows) = preview["rows"].as_array() {
            for l in rows {
                if n(l, "weight") > 0 && l["flags"].as_array().is_some_and(|v| !v.is_empty()) {
                    add(
                        "warn",
                        "slow",
                        format!("{name} · {} 未达到调度目标", s(l, "name")),
                        "在预演中对比首字延迟、生成速度和失败率。",
                        "simulate",
                        name,
                        json!([name, l["channel"]]),
                    )
                }
            }
        }
    }
    for p in db.all("SELECT p.id,p.name,p.budget,r.prepaid,r.expires,w.balance-w.held available,u.used FROM projects p LEFT JOIN project_rules r ON r.project=p.id LEFT JOIN wallets w ON w.project=p.id LEFT JOIN (SELECT project,total(charged+hold) used FROM usage_daily WHERE accountDay>=? GROUP BY project) u ON u.project=p.id WHERE p.enabled=1",[boundary(at,db.zone,"month")])?{
        let id=s(&p,"id");
        let name=s(&p,"name");
        let sub=plans::active(db,id,at)?;
        if nearing(n(&p,"budget"),p["used"].as_f64().unwrap_or_default() as i64){add("warn","project_limit",format!("{name} 月预算已用至 85% 以上"),"已计入在途预留。请核对用量或调整预算。","edit-project",id,json!(id))}
        if sub["paused"]==true{add("bad","subscription_expired",format!("{name} 的套餐服务已暂停"),"确认续订计划，或调整套餐结束后的策略。","term-list",id,json!(id))}
        else if sub["active"]==true&&nearing(n(&sub["terms"],"quota"),n(&sub,"charged")+n(&sub,"held")){add("warn","subscription_low",format!("{name} 的套餐剩余不足 15%"),"已计入在途预留。请核对下次重置时间和补差策略。","term-list",id,json!(id))}
        if p["prepaid"]==1&&n(&p,"available")<=0&&n(&sub,"available")<=0{add("warn","wallet_empty",format!("{name} 可用余额为零"),"需要预付的请求会暂停，请核对预留或补充余额。","wallet",id,json!(id))}
        if let Some(t)=p["expires"].as_i64().filter(|&t|t<at+3*DAY){add("warn","project_expiry",format!("{name} {}",if t<=at{"已到期"}else{"将在三天内到期"}),"有效期影响项目中的所有密钥。","edit-project",id,json!(id))}
    }
    for k in db.all("SELECT id,name,budget,period,expires FROM keys WHERE enabled=1 AND revoked IS NULL AND (budget IS NOT NULL OR expires BETWEEN ?1 AND ?2)",params![at,at+3*DAY])?{
        let id=s(&k,"id");
        let name=s(&k,"name");
        if k["expires"].as_i64().is_some_and(|t|t>at&&t<at+3*DAY){add("warn","expiring",format!("{name} 将在三天内到期"),"如仍在使用，请轮换密钥或调整有效期。","edit-key",id,json!(id))}
        if n(&k,"budget")>0&&nearing(n(&k,"budget"),db.scalar("SELECT coalesce(sum(charged+hold),0) FROM usage_daily WHERE key=? AND accountDay>=?",params![id,boundary(at,db.zone,s(&k,"period"))])?){
            add("warn","key_limit",format!("{name} 已使用至少 85% 的预算"),"请检查近期调用来源和预留金额。","edit-key",id,json!(id))
        }
    }
    for r in db.all(
        "SELECT id,reason,issue FROM price_releases WHERE status='conflict' AND acknowledged=0",
        [],
    )? {
        add(
            "warn",
            "price_conflict",
            format!("计划调价未生效 · {}", s(&r, "reason")),
            s(&r, "issue"),
            "price-release",
            s(&r, "id"),
            r["id"].clone(),
        )
    }
    alerts.sort_by_key(|a| match s(a, "level") {
        "bad" => 0,
        "warn" => 1,
        _ => 2,
    });
    Ok(alerts)
}
pub fn metrics(db: &Store, app: &App) -> Result<Response> {
    let mut out = String::with_capacity(2300);
    let statuses = db.all("SELECT status,count(*) n FROM requests GROUP BY status", [])?;
    let recent=db.all("SELECT coalesce(outcome,'unknown') outcome,count(*) n FROM requests WHERE started>=? GROUP BY outcome",[now()-60000])?;
    let health = app.routes.health();
    let channels = db.all("SELECT id FROM channels WHERE enabled=1 AND archived=0", [])?;
    let count = |v: &[V], key: &str, tag: &str| {
        v.iter()
            .filter(|r| r[key] == tag)
            .map(|r| n(r, "n"))
            .sum::<i64>()
    };
    out.push_str("# TYPE niceapi_requests_total gauge\n");
    for tag in [
        "ok",
        "failed",
        "pending",
        "partial",
        "cancelled",
        "review",
        "released",
        "settled",
    ] {
        let _ = writeln!(
            out,
            "niceapi_requests_total{{status=\"{tag}\"}} {}",
            count(&statuses, "status", tag)
        );
    }
    out.push_str("# TYPE niceapi_requests_last_minute gauge\n");
    for tag in ["ok", "failed", "partial", "cancelled", "unknown"] {
        let _ = writeln!(
            out,
            "niceapi_requests_last_minute{{outcome=\"{tag}\"}} {}",
            count(&recent, "outcome", tag)
        );
    }
    out.push_str("# TYPE niceapi_channels gauge\n");
    for tag in ["healthy", "cooling", "degraded", "probe", "unknown"] {
        let value = channels
            .iter()
            .filter(|c| health[s(c, "id")]["state"].as_str().unwrap_or("unknown") == tag)
            .count();
        let _ = writeln!(out, "niceapi_channels{{state=\"{tag}\"}} {value}");
    }
    let mut gauge = |key: &str, value: i64| {
        let _ = writeln!(out, "# TYPE niceapi_{key} gauge\nniceapi_{key} {value}");
    };
    for tag in ["pending", "review"] {
        gauge(&format!("{tag}_requests"), count(&statuses, "status", tag));
    }
    gauge("incidents_open",db.scalar("SELECT count(*) FROM incidents WHERE resolved IS NULL AND owner IS NULL AND muted IS NULL",[])?);
    gauge("incidents_quiet",db.scalar("SELECT count(*) FROM incidents WHERE resolved IS NULL AND (owner IS NOT NULL OR muted IS NOT NULL)",[])?);
    gauge("incident_scan_ok", i64::from(app.alerts.healthy()));
    for (key, query) in [
        (
            "batches_running",
            "SELECT count(*) FROM batches WHERE ended IS NULL",
        ),
        (
            "batch_items_queued",
            "SELECT coalesce(sum(total-completed-failed-(running IS NOT NULL)),0) FROM batches WHERE ended IS NULL",
        ),
        (
            "monitors_enabled",
            "SELECT count(*) FROM monitors WHERE enabled=1",
        ),
        (
            "monitors_failing",
            "SELECT count(*) FROM monitors WHERE enabled=1 AND failures>=2",
        ),
        (
            "video_tasks_pending",
            "SELECT count(*) FROM video_tasks WHERE next IS NOT NULL",
        ),
        (
            "payment_reviews",
            "SELECT count(*) FROM deposits WHERE status='review'",
        ),
        (
            "notifications_failed",
            "SELECT count(*) FROM incident_events WHERE delivery='failed'",
        ),
    ] {
        gauge(key, db.scalar(query, [])?)
    }
    #[cfg(target_os = "linux")]
    if let Ok(status) = std::fs::read_to_string("/proc/self/status")
        && let Some(kb) = status.lines().find_map(|l| {
            l.strip_prefix("VmRSS:")?
                .split_whitespace()
                .next()?
                .parse::<i64>()
                .ok()
        })
    {
        gauge("resident_memory_bytes", kb * 1024)
    }
    Ok((
        [("content-type", "text/plain; version=0.0.4; charset=utf-8")],
        out,
    )
        .into_response())
}
