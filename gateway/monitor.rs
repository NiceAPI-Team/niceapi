//! An opt-in, spending-limited probe, pinned to one model and one channel.
//! A probe has its own accounting and can never consume a project wallet.
use crate::{
    adapter, auth, catalog,
    crypto::{id, sha},
    db::{Store, boundary, now},
    error::{Error, Result, choice, flag, number, text},
    money,
    request::Input,
    routing::{Lane, Lease},
    server::App,
};
use rusqlite::params;
use serde_json::{Value as V, json};
pub const PROMPT: &str = "Reply only with the integers 1 to 20 in order, separated by spaces.";
const SELECT: &str = "SELECT m.*,m.config AS 'options:json',m.enabled AS 'enabled:bool',c.name FROM monitors m JOIN channels c ON c.id=m.channel";
pub struct Probe {
    pub request: Input,
    pub lane: Lane,
    pub model_version: i64,
    pub planned: i64,
    pub window: i64,
    pub minimum: i64,
}
pub struct Job {
    pub plan: V,
    pub probe: Probe,
    pub id: String,
    pub actor: String,
    pub started: i64,
    pub _lease: Lease,
}
fn target(db: &Store, app: &App, name: &str, channel: &str, stream: bool) -> Result<Probe> {
    let mut m = catalog::get(db, name)?;
    if m["enabled"] != true || m["kind"] != "chat" {
        return Err(Error::invalid("请使用已开启的对话模型"));
    }
    let lane = crate::routing::lanes(db, &m, None, "", 1)?
        .into_iter()
        .find(|l| l.id == channel && l.weight > 0)
        .ok_or_else(|| Error::invalid("当前线路不可用或权重为零"))?;
    let cost = lane
        .cost
        .as_ref()
        .ok_or_else(|| Error::invalid("实测之前请先设置这条线路的采购价"))?;
    let output = m["maxOutput"].as_i64().unwrap_or(64).min(64);
    let mut request = Input {
        endpoint: "chat".into(),
        alias: name.into(),
        files: vec![],
        stream,
        counting: false,
        input: 0,
        output,
        chain: Default::default(),
        vector: 0,
        body: json!({"model":name,"stream":stream,"max_tokens":output,"messages":[{"role":"user","content":PROMPT}]}),
    };
    request.prepare(&mut m)?;
    let draft = adapter::preview(&app.net, &request, &lane)?
        .build()
        .map_err(adapter::transport)?;
    let size = draft
        .body()
        .and_then(|v| v.as_bytes())
        .ok_or_else(Error::internal)?
        .len();
    request.input = request.input.max(size as i64 + 160);
    if !request
        .exclusions(std::slice::from_ref(&lane), &request.required())
        .0
        .is_empty()
    {
        return Err(Error::invalid("此线路不支持所选输出模式或长度"));
    }
    let planned = money::ceiling(cost, request.input, request.output)?;
    Ok(Probe {
        request,
        lane,
        planned,
        model_version: m["version"].as_i64().unwrap_or(0),
        window: m["tuning"]["window"].as_i64().unwrap_or(900),
        minimum: m["tuning"]["minSamples"].as_i64().unwrap_or(3),
    })
}
fn stats(db: &Store, id: &V) -> Result<V> {
    db.one("SELECT count(*) runs,coalesce(sum(accounted),0) accounted,coalesce(sum(cost IS NULL),0) unknown,coalesce(sum(cost),0) known FROM measurements WHERE monitor=? AND started>=?",params![id.as_str(),boundary(now(),db.zone,"day")])
}
fn due_at(t: i64, minutes: i64) -> Option<i64> {
    (minutes > 0).then_some(t + minutes * 60000)
}
pub fn status(db: &Store, one: Option<&String>) -> Result<V> {
    let mut plans = db.all(
        &format!("{SELECT} WHERE (?1 IS NULL OR m.id=?1) ORDER BY m.enabled DESC,m.updated DESC"),
        [one],
    )?;
    if one.is_some() && plans.is_empty() {
        return Err(Error::missing());
    }
    for p in &mut plans {
        p.as_object_mut().unwrap().remove("config");
        p["stats"] = stats(db, &p["id"])?;
        p["history"] = json!(db.all(
            "SELECT * FROM measurements WHERE monitor=? ORDER BY started DESC,rowid DESC LIMIT ?",
            params![p["id"].as_str(), if one.is_some() { 60 } else { 1 }]
        )?);
    }
    let active = db
        .find(
            "SELECT monitor FROM measurements WHERE ended IS NULL LIMIT 1",
            [],
        )?
        .map(|v| v["monitor"].clone());
    Ok(json!({"plans":plans,"active":active,"failed":false}))
}
pub fn configure(db: &Store, app: &App, actor: &str, d: &V, preview: bool) -> Result<V> {
    let name = text(d, "model", 160)?;
    let channel = text(d, "channel", 128)?;
    let old = db
        .find(
            "SELECT id,version FROM monitors WHERE model=? AND channel=?",
            params![name, channel],
        )?
        .unwrap_or(V::Null);
    catalog::revision(&old, d)?;
    let minutes = number(d, "minutes", 0, 0, 1440)?;
    let stream = flag(d, "stream", true)?;
    let participate = flag(d, "participate", false)?;
    let when = choice(d["when"].as_str().unwrap_or("idle"), &["idle", "always"])?;
    let timeout = number(d, "timeout", 15, 2, 90)?;
    let runs = number(d, "dailyRuns", 8, 1, 1440)?;
    let probe = target(db, app, name, channel, stream)?;
    let budget = money::budget(&d["dailyBudget"])?
        .filter(|n| *n >= probe.planned)
        .ok_or_else(|| Error::invalid("请填写足够覆盖一次实测的单日预算"))?;
    let day = stats(db, &old["id"])?;
    let mut left = (runs - day["runs"].as_i64().unwrap_or(0)).max(0);
    if probe.planned > 0 {
        left = left.min((budget - day["accounted"].as_i64().unwrap_or(0)).max(0) / probe.planned)
    }
    let lane = &probe.lane;
    let version = old["version"].as_i64().unwrap_or(0);
    let mut config = json!({"minutes":minutes,"stream":stream,"participate":participate,"when":when,"timeout":timeout,"dailyRuns":runs,"dailyBudget":budget});
    let mut view = json!({"id":old["id"],"version":version,"model":name,"channel":channel,"modelVersion":probe.model_version,"channelVersion":lane.version,"name":lane.name,"upstream":lane.remote,"provider":lane.provider,"prompt":PROMPT,"input":probe.request.input,"output":probe.request.output,"planned":probe.planned,"options":config,"timeout":timeout.min(lane.timeout as i64)});
    let revision = sha(&view.to_string());
    if preview {
        view["revision"] = json!(revision);
        view["stats"] = day;
        view["remaining"] = json!(left);
        view["window"] = json!(probe.window);
        view["minSamples"] = json!(probe.minimum);
        return Ok(view);
    }
    if d["revision"] != revision || d["confirmed"] != true {
        return Err(Error::conflict());
    }
    if db.exists(
        "SELECT 1 FROM measurements WHERE monitor=? AND ended IS NULL",
        [old["id"].as_str()],
    )? {
        return Err(Error::conflict());
    }
    let key = old["id"]
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| id("mon"));
    config["engine"] = json!("rust-v1");
    config["upstream"] = json!(lane.remote);
    config["planned"] = json!(probe.planned);
    config["output"] = json!(probe.request.output);
    let t = now();
    db.execute("INSERT INTO monitors(id,model,channel,modelVersion,channelVersion,config,enabled,version,updated,due) VALUES(?,?,?,?,?,?,1,1,?,?) ON CONFLICT(model,channel) DO UPDATE SET modelVersion=excluded.modelVersion,channelVersion=excluded.channelVersion,config=excluded.config,enabled=1,version=monitors.version+1,updated=excluded.updated,due=excluded.due,reason=NULL,failures=0",
        params![key,name,channel,probe.model_version,lane.version,config.to_string(),t,due_at(t,minutes)])?;
    db.audit(
        actor,
        "monitor.configure",
        &key,
        json!({"model":name,"channel":channel,"options":config}),
    )?;
    app.routes.forget_checks(name, channel);
    Ok(json!({"id":key,"version":version+1}))
}
fn find(db: &Store, d: &V) -> Result<V> {
    let row = db.one(&format!("{SELECT} WHERE m.id=?"), [text(d, "id", 128)?])?;
    catalog::revision(&row, d)?;
    Ok(row)
}
pub fn pause(db: &Store, app: &App, actor: &str, d: &V, ack: bool) -> Result<V> {
    let plan = find(db, d)?;
    if plan["enabled"] == ack {
        return Err(Error::conflict());
    }
    let key = text(&plan, "id", 128)?;
    db.execute("UPDATE monitors SET enabled=0,due=NULL,reason='manual',version=version+1,updated=? WHERE id=?",params![now(),key])?;
    db.audit(
        actor,
        if ack { "monitor.ack" } else { "monitor.pause" },
        key,
        json!({}),
    )?;
    app.routes
        .forget_checks(text(&plan, "model", 160)?, text(&plan, "channel", 128)?);
    Ok(json!({"paused":true}))
}
fn begin(db: &Store, app: &App, p: V, actor: Option<String>) -> Result<Option<Job>> {
    let manual = actor.is_some();
    let actor = actor.unwrap_or_else(|| "system".into());
    if p["enabled"] != true {
        return Err(Error::conflict());
    }
    if db.exists("SELECT 1 FROM measurements WHERE ended IS NULL", [])? {
        if manual {
            return Err(Error::new(409, "monitor_busy", "另一个实测正在执行"));
        }
        return Ok(None);
    }
    let key = text(&p, "id", 128)?;
    let model = text(&p, "model", 160)?;
    let channel = text(&p, "channel", 128)?;
    let opts = &p["options"];
    let stream = opts["stream"] == true;
    let started = now();
    let minutes = opts["minutes"].as_i64().unwrap_or(0);
    let due = due_at(started, minutes);
    let skip =
        |reason: &'static str, msg: &'static str, next: Option<i64>| -> Result<Option<Job>> {
            if manual {
                return Err(Error::new(409, reason, msg));
            }
            db.execute(
                "UPDATE monitors SET reason=?,due=? WHERE id=?",
                params![reason, next, key],
            )?;
            Ok(None)
        };
    let probe = target(db, app, model, channel, stream)?;
    if opts["engine"] != "rust-v1"
        || p["modelVersion"] != probe.model_version
        || p["channelVersion"] != probe.lane.version
        || opts["planned"] != probe.planned
        || opts["upstream"] != probe.lane.remote
        || opts["output"] != probe.request.output
    {
        return Err(Error::conflict());
    }
    let day = stats(db, &p["id"])?;
    if day["runs"].as_i64().unwrap_or(0) >= opts["dailyRuns"].as_i64().unwrap_or(0)
        || day["accounted"]
            .as_i64()
            .unwrap_or(0)
            .saturating_add(probe.planned)
            > opts["dailyBudget"].as_i64().unwrap_or(0)
    {
        return skip(
            "check_budget",
            "今日次数或预算已用完",
            Some(boundary(
                boundary(started, db.zone, "day") + 36 * 3600000,
                db.zone,
                "day",
            )),
        );
    }
    if !manual&&opts["when"]=="idle"&&db.exists("SELECT 1 FROM requests WHERE model=? AND channel=? AND started>=? AND stream=? AND outcome='ok'",params![model,channel,started-minutes*60000,stream])?{return skip("recent","已有近期成功样本",due)}
    let Some(lease) = app.routes.probe(
        &probe.lane,
        model,
        probe.request.input + probe.request.output,
    ) else {
        return skip("occupied", "线路忙碌、冷却中或已经达到限额", due);
    };
    let mid = id("measure");
    db.execute("INSERT INTO measurements(id,monitor,version,started,manual,stream,upstream,status,planned,accounted) VALUES(?,?,?,?,?,?,?,'running',?,?)",params![mid,key,p["version"].as_i64(),started,manual,stream,probe.lane.remote,probe.planned,probe.planned])?;
    db.execute(
        "UPDATE monitors SET due=?,reason=NULL WHERE id=?",
        params![due, key],
    )?;
    db.audit(
        &actor,
        "monitor.start",
        key,
        json!({"measurement":mid,"manual":manual,"planned":probe.planned}),
    )?;
    Ok(Some(Job {
        probe,
        plan: p,
        id: mid,
        actor,
        started,
        _lease: lease,
    }))
}
pub async fn run(app: App, hash: String, csrf: String, d: V) -> Result<V> {
    let a = app.clone();
    let job=app.db.write(move|db|{
        let auth=auth::require(db,&hash,Some(&csrf))?;auth.admin()?;
        if d["confirmed"]!=true{return Err(Error::invalid("请确认本次实测"))}
        let p=find(db,&d)?;
        let last=db.find("SELECT id FROM measurements WHERE monitor=? ORDER BY started DESC,rowid DESC LIMIT 1",[p["id"].as_str()])?;
        if last.map_or(V::Null,|v|v["id"].clone())!=d["latest"]{return Err(Error::conflict())}
        begin(db,&a,p,Some(auth.name))?.ok_or_else(Error::conflict)
    }).await?;
    crate::measure::execute(app, job).await
}
pub async fn due(app: &App) -> Result<()> {
    let a = app.clone();
    let next=app.db.write(move|db|{
        let Some(plan)=db.find(&format!("{SELECT} WHERE m.enabled=1 AND m.due<=? ORDER BY m.due LIMIT 1"),[now()])? else{return Ok(None)};
        let key=text(&plan,"id",128)?.to_owned();
        begin(db,&a,plan,None).or_else(|e|{
            if e.status.is_server_error(){return Err(e)}
            db.execute("UPDATE monitors SET enabled=0,due=NULL,version=version+1,reason='reconfirm' WHERE id=?",[&key])?;
            db.audit("system","monitor.pause",&key,json!({"reason":e.code}))?;
            Ok(None)
        })
    }).await?;
    if let Some(job) = next {
        crate::measure::execute(app.clone(), job).await?;
    }
    Ok(())
}
