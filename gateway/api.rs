use crate::{
    access,
    auth::{self, Session},
    catalog, commerce,
    db::{Store, date, now},
    error::{Error, Result, choice, flag, number, strings, text},
    ledger, mfa,
    money::{self, Usage},
    network::header,
    plans, rewards,
    routing::{self, RouteQuery},
    server::{App, Query},
};
use axum::{
    Json,
    http::HeaderMap,
    response::{IntoResponse, Response},
};
use rusqlite::params;
use serde_json::{Value as V, json};

fn profile(db: &Store, user: &Session) -> Result<V> {
    let mut v = json!({"version":0,"displayName":"","theme":"system","motion":true,"compact":false,"favorites":[],"project":"","start":"desk","budgetAlert":80,"expiryDays":7,"balanceAlert":"0","review":true,"planDays":3,"range":"7d","avatar":"iris","shortcuts":["keys","play","catalog","logs"],"hiddenNav":[]});
    if let V::Object(data) = db.setting(&format!("profile:{}", user.id))? {
        v.as_object_mut().unwrap().extend(data)
    }
    // A reassigned account can still have its old project saved. Fall back to
    // its current assignment so unrelated profile edits do not resubmit it.
    if !user.is_admin() && v["project"].as_str() != user.project.as_deref() {
        v["project"] = json!("");
    }
    Ok(v)
}
fn set_profile(db: &Store, s: &Session, d: &V) -> Result<V> {
    let mut next = profile(db, s)?;
    catalog::revision(&next, d)?;
    next["version"] = json!(next["version"].as_i64().unwrap_or(0) + 1);
    for key in [
        "displayName",
        "avatar",
        "start",
        "range",
        "project",
        "defaultModel",
        "balanceAlert",
    ] {
        if let Some(value) = d.get(key) {
            let v = value
                .as_str()
                .filter(|t| {
                    t.chars().count() <= if key == "displayName" { 48 } else { 160 }
                        && !t.chars().any(char::is_control)
                })
                .ok_or_else(|| Error::invalid("偏好设置格式有误"))?;
            if key == "project" && !v.is_empty() {
                s.scope(v)?;
                if !db.exists("SELECT 1 FROM projects WHERE id=?", [v])? {
                    return Err(Error::missing());
                }
            }
            if key == "balanceAlert" {
                money::budget(value)?;
            }
            next[key] = json!(v)
        }
    }
    if let Some(theme) = d["theme"].as_str() {
        next["theme"] = json!(choice(theme, &["light", "dark", "system", "auto"])?)
    }
    for key in ["motion", "compact", "review", "hideBalance"] {
        if d.get(key).is_some() {
            next[key] = json!(flag(d, key, false)?)
        }
    }
    for key in ["favorites", "hiddenNav", "shortcuts"] {
        if d.get(key).is_some() {
            next[key] = json!(strings(&d[key], 200)?)
        }
    }
    for key in ["budgetAlert", "expiryDays", "planDays"] {
        if d.get(key).is_some() {
            next[key] = json!(number(d, key, 0, 0, 100)?)
        }
    }
    db.set(&format!("profile:{}", s.id), &next)?;
    db.audit(
        &s.name,
        "profile.update",
        &s.id,
        json!({"version":next["version"]}),
    )?;
    Ok(next)
}
pub(crate) fn homepage(db: &Store) -> Result<V> {
    crate::site::settings(db)
}
fn set_home(db: &Store, s: &Session, d: &V) -> Result<V> {
    crate::site::save(db, s, d)
}
fn public_site(db: &Store) -> Result<V> {
    crate::site::public(db)
}
fn state(db: &Store, app: &App, s: &Session) -> Result<V> {
    let root = s.is_admin();
    let rules = access::rules(db, s.project())?;
    let mut catalog = vec![];
    let live = catalog::live_channels(db)?;
    for mut m in catalog::models(db)? {
        if root {
            let summary = catalog::public_model(&m, &live, &V::Null);
            for k in [
                "available",
                "contextLimit",
                "routingPreferences",
                "blocked",
                "endpoints",
            ] {
                m[k] = summary[k].clone();
            }
            catalog.push(m)
        } else if m["enabled"] == true
            && access::includes(&rules["models"], m["name"].as_str().unwrap())
        {
            catalog.push(catalog::public_model(
                &m,
                &live,
                &rules["protection"]["channels"],
            ))
        }
    }
    if !root {
        crate::agreements::annotate(db, s.project(), &mut catalog)?;
    }
    for m in &mut catalog {
        crate::market::attach(db, m)?;
    }
    let scope = if root { None } else { s.project.as_deref() };
    let mut v = json!({"clock":now(),"date":date(now(),db.zone),"zone":db.zone.name(),"demo":app.cfg.demo,"maxBody":app.cfg.limit,
        "viewerId":s.id,"user":s.user_info(db)?,"profile":profile(db,s)?,"projects":access::projects(db,s)?,"keys":access::keys(db,s)?,"models":catalog,
        "rewards":rewards::state(db,s)?,"hasReview":db.exists("SELECT 1 FROM requests WHERE status='review' AND (?1 IS NULL OR project=?1)",[scope])?,
        "hasRequests":db.exists("SELECT 1 FROM requests WHERE ?1 IS NULL OR project=?1",[scope])?,"desk":crate::reports::desk(db,scope)?});
    v["bulletins"] = crate::site::inbox(db, s)?;
    if s.role == "member" {
        v["reminders"] = crate::site::reminders(db, s, &v)?;
    }
    if root {
        v["database"] = json!({"engine":"SQLite","relays":0,"control":true});
        #[cfg(feature = "sql-store")]
        if !db.database_status.borrow().is_null() {
            v["database"] = db.database_status.borrow().clone();
        }
        v["channels"] = json!(catalog::channels(db)?);
        v["health"] = app.routes.health();
        v["users"]=json!(db.all("SELECT id,name,role,project,enabled AS 'enabled:bool',created FROM users ORDER BY created DESC",[])?);
        v["openAlerts"]=json!(db.scalar("SELECT count(*) FROM incidents WHERE resolved IS NULL AND owner IS NULL AND muted IS NULL",[])?);
        v["draftCount"] = json!(db.scalar("SELECT count(*) FROM model_drafts", [])?);
        v["depositQueue"] = json!(db.scalar(
            "SELECT (SELECT count(*) FROM deposits WHERE status IN ('pending','review'))+(SELECT count(DISTINCT f.deposit) FROM finance_creem_cases f JOIN deposits d ON d.id=f.deposit WHERE f.status='open' AND d.status NOT IN ('pending','review'))+(SELECT count(*) FROM deposits d JOIN config e ON e.key='epay:order:'||d.id WHERE d.status='settled' AND e.value->>'caseOpen'=1)",
            []
        )?);
        v["site"] = homepage(db)?;
    }
    Ok(v)
}
fn read(db: &Store, app: &App, s: &Session, p: &str, q: &Query) -> Result<V> {
    let project = q
        .get("project")
        .map(String::as_str)
        .filter(|x| !x.is_empty())
        .unwrap_or_else(|| s.project());
    s.scope(project)?;
    match p {
        "state" => return state(db, app, s),
        "site/news" => return crate::site::inbox(db, s),
        "profile" => return profile(db, s),
        "security" => return mfa::info(db, s),
        "projects" => return Ok(json!(access::projects(db, s)?)),
        "keys" => return Ok(json!(access::keys(db, s)?)),
        "rewards" => return rewards::state(db, s),
        "desk" | "summary" | "usage" => {
            return crate::reports::desk(
                db,
                if s.is_admin() && !q.contains_key("project") {
                    None
                } else {
                    Some(project)
                },
            );
        }
        "commerce" | "wallet" => {
            let compact = q.get("compact").is_some_and(|v| v == "1");
            return commerce::detail(db, s, project, app, compact);
        }
        "deposits" => return commerce::deposits(db, s),
        "subscriptions" => return plans::timeline(db, s, project),
        _ => {}
    }
    s.admin()?;
    if let Some(id) = p.strip_prefix("alerts/") {
        return crate::alerts::detail(db, id);
    }
    let count = |key: &str| {
        q.get(key)
            .and_then(|x| x.parse::<i64>().ok())
            .unwrap_or(i64::MAX)
    };
    match p{
        "diagnostics"=>crate::diagnostics::report(db,app),
        "extensions"=>crate::extensions::overview(db),
        "extensions/channels" => crate::extensions::channel_overview(db),
        "pricing/agreements"=>crate::agreements::detail(db,project),
        "pricing"=>crate::pricing::history(db,q),
        _ if p.starts_with("pricing/")=>crate::pricing::detail(db,&p[8..]),
        "status-page"=>crate::status::settings(db),
        "monitor"=>crate::monitor::status(db,q.get("id")),
        "audit"=>{
            let subject=q.get("subject");
            let search=q.get("q").map(|v|v.trim()).filter(|v|!v.is_empty());
            if search.is_some_and(|x|x.len()>256){return Err(Error::invalid("搜索内容过长"))}
            let mut rows=db.all("SELECT id,at,actor,action,subject,detail AS 'detail:json' FROM audit WHERE id<?1 AND (?2 IS NULL OR subject=?2) AND (?3 IS NULL OR instr(lower(actor||' '||action||' '||subject),lower(?3))) ORDER BY id DESC LIMIT 101",params![count("before"),subject,search])?;
            let more=rows.len()>100;
            rows.truncate(100);
            Ok(json!({"rows":rows,"more":more}))
        }
        "channels"=>Ok(json!(catalog::channels(db)?)),
        "models"=>Ok(json!(catalog::models(db)?)),
        "models/versions"|"models/history"=>{
            let name=q.get("name").ok_or_else(Error::missing)?;
            let sql=if p=="models/history"{"SELECT id,model,rate AS 'rate:json',at,actor,reason FROM prices WHERE model=? ORDER BY id DESC LIMIT 100"}else{"SELECT model,revision,spec AS 'spec:json',at,actor,reason FROM model_versions WHERE model=? ORDER BY revision DESC LIMIT 100"};
            Ok(json!(db.all(sql,[name])?))
        },
        "users"=>Ok(json!(db.all("SELECT id,name,role,project,enabled AS 'enabled:bool',created FROM users ORDER BY created DESC",[])?)),
        "plans"=>Ok(json!(plans::list(db,false)?)),
        "health"=>Ok(app.routes.health()),
        "alerts"=>crate::alerts::history(db,app,q),
        "imports"=>crate::imports::drafts(db),
        "inventory"=>crate::inventory::detail(db,q.get("channel").ok_or_else(Error::missing)?),
        "homepage"=>homepage(db),
        "reward-program"=>rewards::program(db),
        "invitations"=>Ok(json!(db.all("SELECT id,project,role,created,expires,used,member,revoked FROM invitations ORDER BY created DESC LIMIT 200",[])?)),
        "vouchers"=>Ok(json!(db.all("SELECT id,prefix,amount,project,created,expires,claimed,claimant,target,revoked FROM vouchers ORDER BY created DESC LIMIT 200",[])?)),
        "referrals"=>Ok(json!(db.all("SELECT r.id,r.created,r.gift,r.bonus,i.name inviter,n.name entrant,p.name project,p.budget,pr.models AS 'models:json' FROM referrals r JOIN users i ON i.id=r.inviter JOIN users n ON n.id=r.entrant JOIN projects p ON p.id=r.project JOIN project_rules pr ON pr.project=p.id WHERE status='pending' ORDER BY r.created LIMIT 100",[])?)),
        _=>Err(Error::missing())
    }
}
pub(crate) fn simulate(db: &Store, app: &App, d: &V) -> Result<V> {
    let mut m = catalog::get(db, text(d, "model", 160)?)?;
    if let Some(tuning) = d.get("tuning") {
        m["tuning"] = catalog::tuning(tuning)?
    }
    let policy = choice(
        d["policy"]
            .as_str()
            .or(m["policy"].as_str())
            .unwrap_or("adaptive"),
        &catalog::POLICIES,
    )?;
    let spec = d["spec"]
        .as_str()
        .or_else(|| {
            m["rate"]["values"]
                .as_object()?
                .keys()
                .next()
                .map(String::as_str)
        })
        .unwrap_or("");
    let qty = if m["rate"]["unit"] == "second" {
        number(d, "quantity", 5, 4, 30)?
    } else if m["rate"]["mode"] == "metered" || m["rate"]["unit"] == "image" {
        number(
            d,
            "quantity",
            1,
            1,
            m["rate"]["maxQuantity"].as_i64().unwrap_or(1),
        )?
    } else {
        1
    };
    let lanes = routing::lanes(db, &m, None, spec, qty)?;
    let tried = strings(&d["exclude"], 32)?.into_iter().collect();
    let sample = if d["sample"].is_object() {
        Usage::parse(&d["sample"])?
    } else {
        Usage {
            input: 1000,
            output: 300,
            ..Usage::default()
        }
    };
    let stream = m["kind"] == "realtime" || flag(d, "stream", true)?;
    let text_model = matches!(
        m["kind"].as_str(),
        Some("chat" | "completion" | "responses")
    );
    let exclusions = lanes
        .iter()
        .filter_map(|l| {
            let limits = &l.constraints;
            let blocked = if stream
                && limits["exclude"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|x| x == "stream"))
            {
                "线路不支持流式"
            } else if text_model
                && (m["maxOutput"].as_i64().is_some_and(|n| sample.output > n)
                    || limits["output"]
                        .as_i64()
                        .is_some_and(|n| n > 0 && sample.output > n))
            {
                "输出超过线路上限"
            } else if text_model
                && limits["context"]
                    .as_i64()
                    .is_some_and(|n| n > 0 && sample.total_in() + sample.output > n)
            {
                "上下文超过线路上限"
            } else {
                return None;
            };
            Some((l.id.clone(), blocked.to_owned()))
        })
        .collect();
    app.routes.preview(&RouteQuery {
        model: &m,
        policy,
        lanes: &lanes,
        stream,
        sample,
        tried: &tried,
        seed: &crate::crypto::sha(d["session"].as_str().unwrap_or("")),
        continuity: d["previousLane"]
            .as_str()
            .filter(|id| !id.is_empty())
            .map(crate::routing::Continuity::Simulate),
        exclusions: &exclusions,
        ceiling: None,
    })
}
fn write(db: &Store, app: &App, s: &Session, p: &str, d: &V) -> Result<V> {
    let parts = p.split('/').collect::<Vec<_>>();
    let item = parts.get(1).copied();
    let action = parts.get(2).copied();
    if parts.len() > 3 || parts.contains(&"") {
        return Err(Error::missing());
    }
    match p {
        "profile" => return set_profile(db, s, d),
        "profile/reminders" => return crate::site::save_reminders(db, s, d),
        "site/news" => return crate::site::acknowledge(db, s, d),
        "keys/bulk" => return crate::capacity::bulk(db, s, d),
        "redeem" => return commerce::redeem(db, s, d),
        "finance/return" => return crate::finance::return_plan(db, s, d),
        "deposits" => return commerce::deposit(db, s, d, None),
        "deposits/decide" => return commerce::decide(db, s, d),
        "purchase/preview" | "purchase/confirm" => {
            return commerce::purchase(db, s, d, p.ends_with("preview"));
        }
        "rewards/daily" | "rewards/transfer" | "referrals/link" => {
            return rewards::actions(db, s, p, d);
        }
        "quote" | "compare" => {
            let model = catalog::get(db, text(d, "model", 160)?)?;
            if !s.is_admin()
                && (model["enabled"] != true
                    || !access::includes(
                        &access::rules(db, s.project())?["models"],
                        text(d, "model", 160)?,
                    ))
            {
                return Err(Error::missing());
            }
            let rate = money::selection(
                &model["rate"],
                d["spec"].as_str().unwrap_or(""),
                d["quantity"].as_i64().unwrap_or(1),
            )?;
            let usage = Usage::parse(d.get("usage").unwrap_or(d))?;
            let ts = if d["at"].is_null() {
                now()
            } else {
                crate::error::number(d, "at", 0, 1, 253402300799999)?
            };
            let mut selected = crate::tariff::select(&rate, ts, flag(d, "batch", false)?)?;
            if !s.is_admin() || d["project"].is_string() {
                let project = d["project"].as_str().unwrap_or_else(|| s.project());
                s.scope(project)?;
                crate::agreements::bind(db, project, text(d, "model", 160)?, ts, &mut selected)?;
            }
            let mut bill = json!(money::invoice(&selected, usage)?);
            if selected["agreement"].is_object() {
                bill["agreement"] = selected["agreement"].clone();
            }
            if selected["priceWindow"].is_string() {
                bill["priceWindow"] = selected["priceWindow"].clone();
                bill["timeZone"] = selected["timeZone"].clone();
                bill["pricedAt"] = json!(ts);
            }
            return Ok(bill);
        }
        _ => {}
    }
    if parts[0] == "keys" {
        return access::save_key(db, s, item, action, d);
    }
    s.admin()?;
    match p {
        "models/card" => crate::market::publish(db, &s.name, d),
        "finance/policy" | "finance/decide" | "finance/void" => crate::finance::write(db, s, p, d),
        "extensions/balances/configure" => crate::extensions::balances::configure(db, &s.name, d),
        "extensions/packages/preview"
        | "extensions/preview"
        | "extensions/publish"
        | "extensions/rollback"
        | "extensions/channels/preview"
        | "extensions/channels/apply" => crate::extensions::write(db, &s.name, p, d),
        "inventory/configure" => crate::inventory::configure(db, &s.name, d),
        "monitor/preview" | "monitor/configure" => {
            crate::monitor::configure(db, app, &s.name, d, p.ends_with("preview"))
        }
        "monitor/pause" | "monitor/ack" => {
            crate::monitor::pause(db, app, &s.name, d, p.ends_with("ack"))
        }
        "pricing/agreements/preview" | "pricing/agreements/publish" => {
            crate::agreements::write(db, &s.name, d, p.ends_with("preview"))
        }
        "pricing/simulate" => crate::pricing::simulate(d),
        "pricing/preview" | "pricing/submit" | "pricing/cancel" | "pricing/ack" => {
            crate::pricing::write(db, &s.name, &p[8..], d)
        }
        "pools/preview" | "pools/provision" => {
            crate::pools::provision(db, app, &s.name, d, p.ends_with("preview"))
        }
        "models/simulate" => simulate(db, app, d),
        "alerts/change" => crate::alerts::change(db, app, &s.name, d),
        "imports/preview" | "imports/stage" => {
            crate::imports::stage(db, app, &s.name, d, p.ends_with("preview"))
        }
        "imports/discard" => crate::imports::discard(db, &s.name, d),
        "protection/preview" => {
            let mut results = Vec::new();
            for value in [
                "联系 test@example.com",
                "密钥 sk-niceapi-sample-only-for-testing",
                "请帮我概括本周的文档",
            ] {
                let mut body = json!({"text":value});
                let ok = crate::protect::apply(d, "chat", &mut body).is_ok();
                results.push(json!({"example":value,"blocked":!ok,"output":if ok{body["text"].clone()}else{V::Null}}))
            }
            Ok(json!(results))
        }
        "models/preview" | "models/publish" => {
            catalog::batch(db, &s.name, d, p.ends_with("preview"))
        }
        "models/rollback" => catalog::restore(db, &s.name, d),
        "models/archive" => catalog::archive(db, &s.name, d),
        "epay/catalog" | "epay/review" => crate::finance::epay::manage(db, app, s, p, d),
        "creem/catalog" | "creem/review" => crate::finance::creem::manage(db, app, s, p, d),
        "commerce" => commerce::save_policy(db, s, d, crate::checkout::mode(app)),
        "homepage" => set_home(db, s, d),
        "status-page/preview" | "status-page/publish" => {
            crate::status::change(db, app, &s.name, d, p.ends_with("preview"))
        }
        "adjust" => commerce::adjust(db, s, d),
        "vouchers" | "invitations" => commerce::issue(db, s, d, p == "invitations"),
        "reward-program" => rewards::configure(db, s, d),
        "referrals/decide" => rewards::decide(db, s, d),
        "subscriptions/preview" | "subscriptions/assign" | "subscriptions/stop" => {
            plans::assign(db, &s.name, d, item.unwrap())
        }
        _ => match parts.as_slice() {
            ["logs", id, "review"] => ledger::reconcile(db, &s.name, id, d),
            ["logs", id, "refund"] => ledger::refund(db, &s.name, id, d),
            ["channels", id, "archive"] => catalog::archive_channel(db, &s.name, id, d),
            ["channels", id, "reset"] => {
                db.audit(&s.name, "channel.reset", id, json!({}))?;
                app.routes.reset(id);
                Ok(json!({"ok":true}))
            }
            ["invitations" | "vouchers", id, "revoke"] => {
                commerce::revoke(db, s, id, parts[0] == "invitations")
            }
            ["channels"] | ["channels", _] => {
                if app.cfg.demo && d["apiKey"].as_str().is_some_and(|a| !a.is_empty()) {
                    return Err(Error::invalid("演示环境请勿填写真实密钥"));
                }
                catalog::save_channel(db, &app.net, &s.name, item, d)
            }
            ["projects"] | ["projects", _] => access::save_project(db, &s.name, item, d),
            ["plans"] | ["plans", _] => plans::save(db, &s.name, item, d),
            _ => Err(Error::missing()),
        },
    }
}
pub async fn handle(
    app: &App,
    h: &HeaderMap,
    path: &str,
    q: Query,
    d: V,
    get: bool,
) -> Result<Response> {
    let a = app.clone();
    let key = auth::cookie(h);
    let csrf = header(h, "x-csrf-token").unwrap_or_default().to_owned();
    if !get && matches!(path, "market/compare" | "site/compare") {
        let private = path == "market/compare";
        return app
            .db
            .report(move |db| {
                let s = if private {
                    Some(auth::require(db, &key, Some(&csrf))?)
                } else {
                    None
                };
                Ok(Json(crate::market::compare(db, s.as_ref(), &d)?).into_response())
            })
            .await;
    }
    if get && crate::reports::handles(path) {
        let p = path.to_owned();
        return app
            .db
            .report(move |db| {
                let s = auth::require(db, &key, None)?;
                crate::reports::handle(db, &s, &p, &q)
            })
            .await;
    }
    if !get && matches!(path, "epay/start" | "epay/sync") {
        let job = tokio::spawn(crate::finance::epay::resolve(
            a,
            key,
            csrf,
            d,
            path == "epay/start",
        ));
        return Ok(Json(job.await.map_err(|_| Error::internal())??).into_response());
    }
    if !get && matches!(path, "creem/start" | "creem/sync") {
        let job = tokio::spawn(crate::finance::creem::resolve(
            a,
            key,
            csrf,
            d,
            path == "creem/start",
        ));
        return Ok(Json(job.await.map_err(|_| Error::internal())??).into_response());
    }
    if !get && matches!(path, "checkout/start" | "checkout/sync") {
        let job = tokio::spawn(crate::checkout::resolve(
            a,
            key,
            csrf,
            d,
            path == "checkout/start",
        ));
        return Ok(Json(job.await.map_err(|_| Error::internal())??).into_response());
    }
    if !get && path == "status-page/external/check" {
        return Ok(Json(crate::status::external::check(app, key, csrf, d).await?).into_response());
    }
    if !get && path == "monitor/run" {
        let job = tokio::spawn(crate::monitor::run(a, key, csrf, d));
        return Ok(Json(job.await.map_err(|_| Error::internal())??).into_response());
    }
    if !get && path == "extensions/balances/check" {
        return Ok(
            Json(crate::extensions::balances::run(app, key, csrf, d).await?).into_response(),
        );
    }
    if get && path == "pricing/catalog" {
        app.db
            .call(move |db| auth::require(db, &key, None)?.admin())
            .await?;
        return app
            .quotes
            .get(
                app.net.public_client(),
                q.get("source").map(String::as_str),
                app.cfg.demo,
                crate::web::accepts_gzip(h),
            )
            .await;
    }
    if !get
        && (path == "inventory/check"
            || path.starts_with("channels/") && path.ends_with("/discover"))
    {
        return Ok(Json(crate::inventory::run(app, key, csrf, path, d).await?).into_response());
    }
    let p = path.to_owned();
    let out = if get {
        app.db
            .call(move |db| {
                if p == "site" {
                    return public_site(db);
                }
                if p == "status" {
                    return crate::status::public(db, &a);
                }
                let s = auth::require(db, &key, None)?;
                read(db, &a, &s, &p, &q)
            })
            .await?
    } else {
        app.db
            .write(move |db| {
                let s = auth::require(db, &key, Some(&csrf))?;
                let out = write(db, &a, &s, &p, &d)?;
                if p == "models/publish" || p == "pools/provision" {
                    for m in d["models"].as_array().into_iter().flatten() {
                        if let Some(name) = m["name"].as_str().or(m.as_str()) {
                            a.routes.forget_checks(name, "")
                        }
                    }
                } else if matches!(p.as_str(), "models/rollback" | "models/archive")
                    && let Some(name) = d["name"].as_str()
                {
                    a.routes.forget_checks(name, "")
                }
                Ok(out)
            })
            .await?
    };
    Ok(Json(out).into_response())
}
