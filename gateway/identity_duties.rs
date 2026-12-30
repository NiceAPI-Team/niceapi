//! Deliberately small projections. These are not the administrator endpoints:
//! a single-operation grant never exposes the full channels, models or audit.
use super::*;

fn cap(role: &Role) -> Result<Option<i64>> {
    if !role.allows("finance.review") {
        return Ok(None);
    }
    money::budget(&json!(role.cap))
}
fn reviewable(amount: i64, cap: Option<i64>, threshold: Option<i64>) -> bool {
    cap.is_some_and(|c| amount <= c) && threshold.is_none_or(|min| amount < min)
}
fn orders(db: &Store, s: &Session, duty: &Duty, offset: i64) -> Result<Vec<V>> {
    let cap = cap(&duty.role)?;
    let threshold = crate::finance::policy(db)?["threshold"].as_i64();
    let mut rows = db.all(
        "SELECT d.id,d.project,p.name,d.amount,d.created,d.updated AS version,d.note
       FROM deposits d JOIN projects p ON p.id=d.project
       WHERE d.status='pending' AND d.method='manual' AND d.applicant<>? AND d.project<>?
         AND (? OR d.project IN (SELECT value FROM json_each(?)))
       ORDER BY d.created,d.id LIMIT ? OFFSET ?",
        params![
            s.id,
            s.project(),
            duty.grant.all,
            json!(duty.grant.projects).to_string(),
            PAGE + 1,
            offset
        ],
    )?;
    for row in &mut rows {
        let ok = reviewable(
            row["amount"].as_i64().ok_or_else(Error::internal)?,
            cap,
            threshold,
        );
        row["actionable"] = json!(ok);
        if !ok {
            row.as_object_mut().unwrap().remove("note");
        }
    }
    Ok(rows)
}
fn projects(db: &Store, duty: &Duty, offset: i64) -> Result<Vec<V>> {
    db.all("SELECT p.id,p.name,p.enabled AS 'enabled:bool',p.created,
        (SELECT COUNT(*) FROM keys k WHERE k.project=p.id AND k.revoked IS NULL AND k.enabled AND (k.expires IS NULL OR k.expires>?1)) AS activeKeys,
        (SELECT MAX(r.started) FROM requests r WHERE r.project=p.id) AS lastUsed
        FROM projects p WHERE ?2 OR p.id IN (SELECT value FROM json_each(?3))
        ORDER BY p.name,p.id LIMIT ?4 OFFSET ?5",
        params![now(),duty.grant.all,json!(duty.grant.projects).to_string(),PAGE+1,offset])
}
fn channels(db: &Store, app: &App, offset: i64) -> Result<Vec<V>> {
    let mut rows=db.all("SELECT id,name,provider,enabled AS 'enabled:bool',version FROM channels WHERE archived=0 ORDER BY name,id LIMIT ? OFFSET ?",[PAGE+1,offset])?;
    let health = app.routes.health();
    for row in &mut rows {
        let h = &health[row["id"].as_str().ok_or_else(Error::internal)?];
        row["health"] = json!({"state":h["state"],"inFlight":h["inFlight"],"rpm":h["rpm"]});
    }
    Ok(rows)
}
fn releases(db: &Store, s: &Session, offset: i64) -> Result<Vec<V>> {
    // Do not deserialize entire release payloads containing purchase costs.
    let mut rows = db.all(
        "SELECT id,scheduled AS version,created,actor<>? AS 'actionable:bool',
        json_array_length(items) AS count FROM price_releases WHERE status='scheduled'
        ORDER BY scheduled,id LIMIT ? OFFSET ?",
        params![s.name, PAGE + 1, offset],
    )?;
    for row in &mut rows {
        let id = text(row, "id", 128)?;
        let items=db.all("SELECT item.value->>'name' AS name,change.value->>'label' AS label,
             change.value->>'before' AS previous,change.value->>'after' AS next,change.value->>'unit' AS unit
             FROM price_releases r JOIN json_each(r.items) item LEFT JOIN json_each(item.value,'$.changes') change
             WHERE r.id=? LIMIT 9",[id])?;
        row["changes"] = json!(items);
    }
    Ok(rows)
}

// Project, invoice and key alerts can include user-provided identifiers in
// the title. Only service incidents are eligible for delegated handling.
const SERVICE_CODES: &str = "('monitor_failed','monitor_paused','inventory_failure','inventory_change','cooling','busy','offline','slow')";

fn alerts(db: &Store, s: &Session, duty: &Duty, offset: i64) -> Result<Vec<V>> {
    let mut rows=db.all(&format!("SELECT id,code,title,level,opened,version,CASE WHEN muted IS NOT NULL THEN 'muted'
          WHEN owner IS NULL THEN 'open' WHEN owner=? THEN 'mine' ELSE 'claimed' END AS state
          FROM incidents WHERE resolved IS NULL AND code IN {SERVICE_CODES} ORDER BY opened DESC,id DESC LIMIT ? OFFSET ?"),params![s.name,PAGE+1,offset])?;
    let models = duty.role.allows("models.read");
    let channels = duty.role.allows("channels.read");
    for r in &mut rows {
        let code = r["code"].as_str().unwrap_or_default();
        let full = match code {
            "offline" => models,
            "cooling" | "busy" | "inventory_failure" | "inventory_change" => channels,
            _ => models && channels,
        };
        if !full {
            r["title"] = json!(match code {
                "offline" => "模型暂无可用线路",
                "cooling" => "渠道处于冷却期",
                "busy" => "渠道并发已满",
                "inventory_failure" => "渠道目录同步失败",
                "inventory_change" => "渠道模型目录有变化",
                "monitor_failed" => "主动探测失败",
                "monitor_paused" => "主动探测已暂停",
                _ => "线路未达到调度目标",
            });
        }
    }
    Ok(rows)
}

pub(super) fn page(
    db: &Store,
    app: &App,
    s: &Session,
    duty: &Duty,
    domain: &str,
    page: i64,
) -> Result<V> {
    let offset = (page - 1) * PAGE;
    let page_params = [PAGE + 1, offset];
    let mut rows=match domain{
        "finance"=>orders(db,s,duty,offset)?,
        "projects"=>projects(db,duty,offset)?,
        "channels"=>channels(db,app,offset)?,
        "pricing"=>releases(db,s,offset)?,
        "models"=>db.all("SELECT name AS id,name,kind,enabled AS 'enabled:bool',version,
           (SELECT rate->>'mode' FROM prices WHERE model=m.name ORDER BY id DESC LIMIT 1) AS mode
           FROM models m WHERE archived=0 ORDER BY name LIMIT ? OFFSET ?",page_params)?,
        "applications"=>db.all("SELECT value->>'id' AS id,value->>'name' AS name,value->>'note' AS note,
           value->>'version' AS version,value->>'created' AS created,value->>'expires' AS expires
           FROM config WHERE key GLOB 'identity:app:*' AND value->>'status'='pending' AND value->>'expires'>?
           ORDER BY value->>'created',key LIMIT ? OFFSET ?",[now(),PAGE+1,offset])?,
        "alerts"=>alerts(db,s,duty,offset)?,
        "audit"=>db.all("SELECT action AS id,COUNT(*) AS count,MAX(at) AS latest
            FROM audit WHERE at>=? GROUP BY action ORDER BY latest DESC,action LIMIT ? OFFSET ?",[now()-DAY,PAGE+1,offset])?,
        _=>return Err(Error::missing()),
    };
    let more = rows.len() > PAGE as usize;
    rows.truncate(PAGE as usize);
    Ok(
        json!({"domain":domain,"rows":rows,"page":page,"more":more,"time":now(),"until":duty.grant.until(s)}),
    )
}

fn payment(db: &Store, s: &Session, duty: &Duty, d: &V) -> Result<V> {
    let id = text(d, "id", 128)?;
    let project = text(d, "project", 128)?;
    if project == s.project()
        || !duty.grant.all && !duty.grant.projects.iter().any(|p| p == project)
    {
        return Err(Error::forbidden());
    }
    let amount = number(d, "expected", 0, 1, 10_000_000_000_000)?;
    let limit = cap(&duty.role)?;
    let threshold = crate::finance::policy(db)?["threshold"].as_i64();
    if !reviewable(amount, limit, threshold) {
        return Err(Error::forbidden());
    }
    let row = db
        .find(
            "SELECT amount,status,updated FROM deposits
      WHERE id=? AND project=? AND applicant<>? AND method='manual'",
            params![id, project, s.id],
        )?
        .ok_or_else(Error::missing)?;
    if row["amount"] != amount || row["status"] == "pending" && row["updated"] != d["version"] {
        return Err(Error::conflict());
    }
    let status = choice(text(d, "action", 16)?, &["settled", "declined"])?;
    let reference = if status == "settled" {
        text(d, "reference", 96)?
    } else {
        ""
    };
    let intent = crate::commerce::optional_intent(d)?
        .ok_or_else(|| Error::invalid("需要唯一的复核编号。"))?;
    // Never hash, persist, or forward the password or one-time factor in a
    // financial idempotency payload. The ledger receives an allow-list only.
    let order = json!({"id":id,"project":project,"expected":amount,"status":status,"reference":reference,
        "decision":text(d,"reason",140)?,"intent":intent,"version":d["version"]});
    crate::commerce::review_deposit(db, PaymentReview { actor: s, order })
}

fn switch(
    db: &Store,
    s: &Session,
    domain: &str,
    id: &str,
    action: &str,
    version: i64,
    reason: &str,
) -> Result<()> {
    let enabled = choice(action, &["enable", "pause"])? == "enable";
    if domain == "channels" {
        if db.execute("UPDATE channels SET enabled=?1,version=version+1 WHERE id=?2 AND version=?3 AND archived=0 AND enabled<>?1",
            params![enabled,id,version])?!=1{return Err(Error::conflict())}
    } else {
        // A catalog revision invalidates future price schedules. Dispatchers
        // cannot use a model switch to silently defeat a scheduled release.
        if db.exists("SELECT 1 FROM price_releases p JOIN json_each(p.items) i WHERE p.status='scheduled' AND i.value->>'name'=?",[id])?{
            return Err(Error::new(409,"scheduled_price","该模型有待生效的价格计划，请联系管理员核对。"));
        }
        let mut m = crate::catalog::get(db, id)?;
        if m["version"] != version || m["enabled"] == enabled {
            return Err(Error::conflict());
        }
        m["enabled"] = json!(enabled);
        // Preserve model history, validation, and monitoring side effects.
        crate::catalog::batch(db, &s.name, &json!({"models":[m],"reason":reason}), false)
            .map_err(|_| Error::conflict())?;
    }
    Ok(())
}

pub(super) fn change(
    db: &Store,
    app: &App,
    s: &Session,
    duty: &Duty,
    domain: &str,
    d: &V,
) -> Result<V> {
    let id = text(d, "id", 160)?;
    let action = text(d, "action", 16)?;
    let reason = text(d, "reason", 140)?;
    let version = number(d, "version", 0, 1, i64::MAX)?;
    let out = match domain {
        "finance" => payment(db, s, duty, d)?,
        "applications" => crate::identity::review_application(db, s, id, action, version)?,
        "channels" | "models" => {
            switch(db, s, domain, id, action, version, reason)?;
            json!({"ok":true})
        }
        "alerts" => {
            choice(action, &["ack", "resume"])?;
            let open = action == "ack";
            if !db.exists(&format!("SELECT 1 FROM incidents WHERE id=? AND version=? AND resolved IS NULL AND muted IS NULL
                AND code IN {SERVICE_CODES} AND ((? AND owner IS NULL) OR (? AND owner=?))"),params![id,version,open,!open,s.name])?{return Err(Error::conflict())}
            crate::alerts::change(
                db,
                app,
                &s.name,
                &json!({"id":id,"version":version,"action":action}),
            )?;
            json!({"ok":true})
        }
        "pricing" => {
            choice(action, &["cancel"])?;
            if !db.exists("SELECT 1 FROM price_releases WHERE id=? AND scheduled=? AND status='scheduled' AND actor<>? AND scheduled>?",
                params![id,version,s.name,now()])?{return Err(Error::conflict())}
            crate::pricing::write(db, &s.name, "cancel", &json!({"id":id}))?
        }
        _ => return Err(Error::forbidden()),
    };
    if out["repeated"] != true {
        db.audit(&s.name,&format!("permissions.act.{domain}"),id,json!({"role":duty.role.id,
            "roleName":duty.role.name,"user":s.id,"grant":duty.grant.id,"action":action,"reason":reason,
            "version":version}))?;
    }
    Ok(out)
}
