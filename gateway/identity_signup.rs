//! Approved applicants set their own password after review. We store no
//! password or password hash for pending applications, only a receipt digest.
use super::*;
const GATE: &str = "identity:registration";
const LIMITS: &str = "identity:limits";
const TTL: i64 = 72 * 60 * 60 * 1000;
const MAX_ACTIVE: i64 = 250;

fn raw(db: &Store) -> Result<V> {
    let cfg = db.setting(GATE)?;
    if cfg.is_null() {
        return Ok(
            json!({"version":0,"mode":"closed","template":"","daily":30,"perNetwork":3,"note":"","gated":false}),
        );
    }
    Ok(cfg)
}
pub(super) fn settings(db: &Store) -> Result<V> {
    let mut v = raw(db)?;
    if let Some(o) = v.as_object_mut() {
        o.remove("gateDigest");
    }
    let usage = db.setting(LIMITS)?;
    let used = if usage["day"] == date(now(), db.zone) {
        usage["count"].as_i64().unwrap_or(0)
    } else {
        0
    };
    v["used"] = json!(used);
    Ok(v)
}
pub(super) fn public(db: &Store) -> Result<V> {
    let v = raw(db)?;
    if v["mode"] == "closed"
        || !db.exists("SELECT 1 FROM users WHERE enabled=1 AND role='admin'", [])?
    {
        return Ok(json!({"mode":"closed"}));
    }
    let rule = policy::get(db, text(&v, "template", 48)?)?;
    Ok(
        json!({"mode":v["mode"],"note":v["note"],"gated":v["gated"],"version":v["version"],
        "paused":!policy::available(db,&rule["models"])? ,
        "budget":rule["budget"],"modelCount":rule["models"].as_array().map(Vec::len),"rpm":rule["rpm"],"parallel":rule["parallel"]}),
    )
}
pub(super) fn queue(db: &Store) -> Result<Vec<V>> {
    db.all("SELECT value->>'id' AS id,value->>'name' AS name,value->>'note' AS note,value->>'credit' AS credit,value->>'status' AS status,value->>'expires' AS expires,value->>'created' AS created,value->>'version' AS version FROM config WHERE key GLOB 'identity:app:*' AND (value->>'expires')>? ORDER BY value->>'created' ASC,key ASC LIMIT 251",[now()])
}
pub(super) fn snapshot(queue: &[V]) -> String {
    let state = queue
        .iter()
        .map(|r| json!([r["id"], r["version"]]))
        .collect::<Vec<_>>();
    sha(&V::Array(state).to_string())
}
pub(super) fn save(db: &Store, s: &Session, d: &V) -> Result<V> {
    let old = raw(db)?;
    revision(&old, d)?;
    let mode = choice(text(d, "mode", 12)?, &["closed", "review", "open"])?;
    let template = if mode == "closed" {
        ""
    } else {
        text(d, "template", 48)?
    };
    if mode != "closed" {
        let card = policy::ready(db, template)?;
        if d["templateVersion"] != card["version"] {
            return Err(Error::conflict());
        }
    }
    let daily = number(d, "daily", 30, 1, 500)?;
    let per = number(d, "perNetwork", 3, 1, 50)?;
    let note = crate::status::clean(d["note"].as_str().unwrap_or(""), 180)?;
    let secret = choice(
        d["access"].as_str().unwrap_or("keep"),
        &["keep", "rotate", "none"],
    )?;
    let mut issued = None;
    let digest = if mode == "closed" || secret == "none" {
        V::Null
    } else if secret == "rotate" {
        let plain = format!("join_{}", token());
        let digest = sha(&plain);
        issued = Some(plain);
        json!(digest)
    } else {
        old["gateDigest"].clone()
    };
    // Text and quota edits apply to future applicants only. A change to
    // eligibility requires explicit confirmation of the exact live queue,
    // even when an approval/withdrawal raced a new application with equal size.
    let changed = old["mode"] != mode || old["template"] != template || old["gateDigest"] != digest;
    let rows = if changed { queue(db)? } else { Vec::new() };
    let pending = rows.len();
    if pending > 0 && (!flag(d, "invalidate", false)? || d["queueRevision"] != snapshot(&rows)) {
        return Err(Error::new(
            409,
            "pending_applications",
            format!("还有 {pending} 份有效回执，请刷新注册设置，核对后再确认作废。"),
        ));
    }
    let version = old["version"].as_i64().unwrap_or(0) + 1;
    let cfg = json!({"version":version,"mode":mode,"template":template,"note":note,"daily":daily,"perNetwork":per,
        "gated":digest.is_string(),"gateDigest":digest});
    if changed {
        db.execute("DELETE FROM config WHERE key GLOB 'identity:app:*'", [])?;
    } else {
        db.execute(
            "DELETE FROM config WHERE key GLOB 'identity:app:*' AND (value->>'expires')<=?",
            [now()],
        )?;
    }
    db.set(GATE, &cfg)?;
    db.audit(
        &s.name,
        "identity.registration",
        GATE,
        json!({"mode":mode,"version":version,"template":template,
        "gated":digest.is_string(),"invalidated":pending,"daily":daily,"perNetwork":per}),
    )?;
    Ok(json!({"gate":settings(db)?,"accessCode":issued}))
}

fn quota(db: &Store, cfg: &V, addr: IpAddr, commit: bool) -> Result<()> {
    let day = date(now(), db.zone);
    let mut caps = db.setting(LIMITS)?;
    if caps["day"] != day {
        let salt = db.vault.seal(&token(), LIMITS)?;
        caps = json!({"day":day,"salt":salt,"count":0,"networks":{}})
    }
    let salt = db
        .vault
        .open(caps["salt"].as_str().ok_or_else(Error::internal)?, LIMITS)?;
    // Bound IPv6 sign-ups to a /64; no raw address is put in settings or audit.
    let subnet = match addr.to_canonical() {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => format!("{:x}", u128::from(ip) >> 64),
    };
    let id = sha(&format!("{salt}:{subnet}"));
    let count = caps["count"].as_i64().unwrap_or(0);
    let own = caps["networks"][&id].as_i64().unwrap_or(0);
    if count >= cfg["daily"].as_i64().unwrap_or(30)
        || own >= cfg["perNetwork"].as_i64().unwrap_or(3)
    {
        return Err(Error::new(
            429,
            "registration_limit",
            "今天的注册名额已用完，请明天再试或联系管理员。",
        ));
    }
    if commit {
        caps["count"] = json!(count + 1);
        caps["networks"][&id] = json!(own + 1);
        db.set(LIMITS, &caps)?;
    }
    Ok(())
}
fn ensure_open(db: &Store, addr: IpAddr, d: &V, mode: &str, commit: bool) -> Result<V> {
    let cfg = raw(db)?;
    if cfg["mode"] != mode
        || !db.exists("SELECT 1 FROM users WHERE enabled=1 AND role='admin'", [])?
    {
        return Err(Error::new(
            403,
            "registration_closed",
            "当前未开放这种注册方式。",
        ));
    }
    revision(&cfg, d)?;
    if let Some(digest) = cfg["gateDigest"].as_str()
        && !same(
            digest,
            &sha(d["accessCode"].as_str().unwrap_or_default().trim()),
        )
    {
        return Err(Error::new(
            403,
            "access_code",
            "注册口令不正确，请向管理员确认。",
        ));
    }
    quota(db, &cfg, addr, commit)?;
    let name = auth::nickname(d)?;
    if db.exists("SELECT 1 FROM users WHERE name=?",[name])?
        || db.exists("SELECT 1 FROM config WHERE key GLOB 'identity:app:*' AND (value->>'name')=? COLLATE NOCASE AND (value->>'expires')>?",params![name,now()])?{
        return Err(Error::new(409,"registration_name","暂时无法使用该用户名，请换一个或查询已有申请。"));
    }
    policy::ready(db, text(&cfg, "template", 48)?)
}
pub(super) fn apply(db: &Store, addr: IpAddr, d: &V) -> Result<V> {
    let rule = ensure_open(db, addr, d, "review", true)?;
    let note = crate::status::clean(text(d, "note", 180)?, 180)?;
    let t = now();
    db.execute(
        "DELETE FROM config WHERE key GLOB 'identity:app:*' AND (value->>'expires')<=?",
        [t],
    )?;
    if db.scalar(
        "SELECT COUNT(*) FROM config WHERE key GLOB 'identity:app:*'",
        [],
    )? >= MAX_ACTIVE
    {
        return Err(Error::new(
            429,
            "registration_queue",
            "当前审核队列已满，请稍后再试。",
        ));
    }
    let name = auth::nickname(d)?;
    let rid = id("reg");
    let receipt = format!("reg_{}", token());
    let expires = t + TTL;
    let row = json!({"id":rid,"version":1,"created":t,"expires":expires,"name":name,"note":note,"status":"pending",
        "digest":sha(&receipt),"policy":rule["id"],"policyVersion":rule["version"]});
    db.set(&format!("identity:app:{rid}"), &row)?;
    db.audit(
        "guest",
        "identity.apply",
        &rid,
        json!({"policy":rule["id"]}),
    )?;
    Ok(json!({"receipt":receipt,"expires":expires,"status":"pending"}))
}
fn receipt(db: &Store, d: &V) -> Result<V> {
    let value = text(d, "receipt", 96)?;
    let r=db.find("SELECT value AS 'app:json' FROM config WHERE key GLOB 'identity:app:*' AND (value->>'digest')=? AND (value->>'expires')>?",params![sha(value),now()])?.ok_or_else(||Error::new(404,"expired_receipt","回执无效、已处理或已过期。"))?;
    Ok(r["app"].clone())
}
fn remove(db: &Store, id: &str) -> Result<()> {
    db.execute(
        "DELETE FROM config WHERE key=?",
        [format!("identity:app:{id}")],
    )?;
    Ok(())
}
pub(super) fn lookup(db: &Store, d: &V, withdraw: bool) -> Result<V> {
    let app = receipt(db, d)?;
    if withdraw {
        let rid = text(&app, "id", 48)?;
        remove(db, rid)?;
        db.audit("guest", "identity.withdraw", rid, json!({}))?;
        return Ok(json!({"ok":true}));
    }
    Ok(
        json!({"name":app["name"],"expires":app["expires"],"status":app["status"],"credit":app["credit"]}),
    )
}
pub(super) fn decide(db: &Store, s: &Session, d: &V) -> Result<V> {
    let rid = text(d, "id", 48)?;
    let key = format!("identity:app:{rid}");
    let mut row = db.setting(&key)?;
    if row["expires"].as_i64().unwrap_or(0) <= now() {
        return Err(is_missing(&row));
    }
    revision(&row, d)?;
    let action = choice(text(d, "action", 12)?, &["approve", "reject", "revoke"])?;
    if action == "revoke" {
        remove(db, rid)?;
    } else {
        if row["status"] != "pending" {
            return Err(Error::conflict());
        }
        if action == "approve" {
            let rule = validate_policy(db, &row)?;
            // Credits are a per-approval decision. Public registration and
            // activation payloads never supply amounts or ledger identities.
            if let Some(amount) = money::budget(&d["credit"])?
                && amount > 0
            {
                if d["templateVersion"] != rule["version"] {
                    return Err(Error::conflict());
                }
                if amount > money::amount(&rule["budget"])? {
                    return Err(Error::invalid("体验金不能超过本项目每月消费上限。"));
                }
                if !flag(d, "confirmCredit", false)? {
                    return Err(Error::invalid("请先确认开通时赠送的体验金。"));
                }
                row["credit"] = json!(money::usd(amount));
                row["issuer"] = json!(s.name);
            }
            row["status"] = json!("approved");
        } else {
            row["status"] = json!("declined");
            // A declined receipt can still be checked, but it no longer reserves a name.
            row["name"] = V::Null;
        }
        row["version"] = json!(2);
        row["note"] = V::Null;
        db.set(&key, &row)?;
    }
    db.audit(
        &s.name,
        &format!("identity.{action}"),
        rid,
        json!({"policy":row["policy"],"credit":row["credit"]}),
    )?;
    Ok(json!({"ok":true}))
}
fn validate_policy(db: &Store, row: &V) -> Result<V> {
    let cfg = raw(db)?;
    if cfg["mode"] != "review" || cfg["template"] != row["policy"] {
        return Err(Error::conflict());
    }
    let rule = policy::ready(db, text(&cfg, "template", 48)?)?;
    if rule["version"] != row["policyVersion"] {
        return Err(Error::conflict());
    }
    Ok(rule)
}
pub(super) fn check(db: &Store, addr: IpAddr, path: &str, d: &V) -> Result<()> {
    if path == "register" {
        ensure_open(db, addr, d, "open", false)?;
    } else {
        let row = receipt(db, d)?;
        if row["status"] != "approved" {
            return Err(Error::new(403, "not_approved", "该申请尚未通过。"));
        }
        validate_policy(db, &row)?;
    }
    Ok(())
}
pub(super) fn enroll(db: &Store, addr: IpAddr, path: &str, d: &V, hash: &str) -> Result<String> {
    let (name, rule, receipt) = if path == "register" {
        (
            auth::nickname(d)?.to_owned(),
            ensure_open(db, addr, d, "open", true)?,
            V::Null,
        )
    } else {
        let row = receipt(db, d)?;
        if row["status"] != "approved" {
            return Err(Error::conflict());
        }
        let rid = text(&row, "id", 48)?;
        let rule = validate_policy(db, &row)?;
        remove(db, rid)?;
        (text(&row, "name", 48)?.to_owned(), rule, row)
    };
    let uid = id("u");
    let mut title = format!("{name} 的个人项目");
    if db.exists("SELECT 1 FROM projects WHERE name=?", [&title])? {
        title.push_str(&format!(" · {}", &uid[2..8]));
    }
    let project = access::save_project(
        db,
        "registration",
        None,
        &json!({
            "name":title,"enabled":true,"budget":rule["budget"],"models":rule["models"],"rpm":rule["rpm"],
            "parallel":rule["parallel"],"prepaid":true,"protection":{"secrets":"block"}
        }),
    )?;
    db.execute(
        "INSERT INTO users VALUES(?,?,?,'member',?,1,?)",
        params![uid, name, hash, project["id"].as_str(), now()],
    )?;
    if let Some(amount) = money::budget(&receipt["credit"])?
        && amount > 0
    {
        let pid = text(&project, "id", 96)?;
        if amount > money::amount(&rule["budget"])? {
            return Err(Error::conflict());
        }
        crate::commerce::post(
            db,
            text(&receipt, "issuer", 48)?,
            pid,
            "credit",
            amount,
            text(&receipt, "id", 48)?,
            "注册审批 · 体验金",
        )?;
    }
    db.audit(
        &name,
        "identity.register",
        &uid,
        json!({"project":project["id"],"policy":rule["id"],"source":path,"receiptId":receipt["id"],"credit":receipt["credit"]}),
    )?;
    Ok(uid)
}
