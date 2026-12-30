//! All mutation entry points run in the caller's single IMMEDIATE transaction.
use crate::{
    access,
    auth::Session,
    catalog::revision,
    crypto::{id, sha, token},
    db::{Store, now},
    error::{Error, Result, choice, flag, number, text},
    money::{self, MAX},
    plans,
};
use rusqlite::params;
use serde_json::{Value as V, json};

pub fn policy(db: &Store, p: &str) -> Result<V> {
    let v = db.setting(&format!("commerce:{p}"))?;
    Ok(if v.is_object() {
        v
    } else {
        json!({"billing":"auto","plans":false,"requests":false,"checkout":false,"version":0})
    })
}
pub fn save_policy(db: &Store, s: &Session, d: &V, mode: Option<&str>) -> Result<V> {
    s.admin()?;
    let p = text(d, "project", 128)?;
    if !db.exists("SELECT 1 FROM projects WHERE id=?", [p])? {
        return Err(Error::missing());
    }
    let old = policy(db, p)?;
    revision(&old, d)?;
    let billing = choice(
        text(d, "billing", 30)?,
        &["auto", "wallet", "plan", "prefer_wallet"],
    )?;
    let checkout = flag(d, "checkout", false)?;
    if checkout && (mode.is_none() || mode != d["provider"].as_str()) {
        return Err(Error::new(
            409,
            "wrong_environment",
            "支付环境已变化或未配置，请刷新后核对",
        ));
    }
    let mut next = json!({"version":old["version"].as_i64().unwrap()+1,"billing":billing,"requests":flag(d,"requests",false)?,"plans":flag(d,"plans",false)?,"checkout":checkout});
    if checkout {
        next["provider"] = json!(mode);
    }
    db.set(&format!("commerce:{p}"), &next)?;
    db.audit(&s.name, "commerce.update", p, next.clone())?;
    Ok(next)
}
pub fn wallet(db: &Store, p: &str) -> Result<V> {
    db.one("SELECT project,balance,held,balance-held AS available,version FROM wallets WHERE project=?",[p])
}
pub fn usable(db: &Store, p: &str) -> Result<()> {
    if !db.exists("SELECT 1 FROM projects p JOIN project_rules r ON p.id=r.project WHERE p.id=? AND p.enabled AND r.prepaid AND (r.expires IS NULL OR r.expires>?)",params![p,now()])?{
        return Err(Error::new(409,"inactive","预付余额未启用或项目已停用"))
    }
    Ok(())
}
pub fn detail(
    db: &Store,
    s: &Session,
    p: &str,
    app: &crate::server::App,
    compact: bool,
) -> Result<V> {
    s.scope(p)?;
    let mode = crate::checkout::mode(app);
    let creem = crate::finance::creem::catalog(db, app, s, p)?;
    let epay = crate::finance::epay::catalog(db, app, s, p)?;
    let mut policy = policy(db, p)?;
    let online =
        mode.is_some() && mode == policy["provider"].as_str() && policy["checkout"] == true;
    policy["checkout"] = json!(online);
    let history_available = db.exists(
        "SELECT 1 FROM deposits WHERE project=? AND applicant=?",
        params![p, s.id],
    )?;
    let cols = if s.is_admin() { ",actor,note" } else { "" };
    let history = if compact {
        vec![]
    } else {
        db.all(&format!("SELECT id,kind,amount,balance,at,ref{cols} FROM movements WHERE project=? ORDER BY id DESC LIMIT 200"),[p])?
    };
    let movements = if compact {
        db.exists("SELECT 1 FROM movements WHERE project=?", [p])?
    } else {
        !history.is_empty()
    };
    let plans = if s.is_admin() || policy["plans"] == true {
        plans::list(db, true)?
            .into_iter()
            .filter(|p| p["terms"]["price"].as_i64().is_some_and(|n| n > 0))
            .collect::<Vec<_>>()
    } else {
        vec![]
    };
    let wallet=db.find("SELECT project,balance,held,balance-held AS available,version FROM wallets WHERE project=?",[p])?;
    Ok(
        json!({"project":p,"hasOrders":history_available,"hasMovements":movements,"provider":mode,"creem":creem,"epay":epay,"policy":policy,"active":usable(db,p).is_ok(),"wallet":wallet,"movements":history,"plans":plans,"current":plans::active(db,p,now())?}),
    )
}
pub fn post(
    db: &Store,
    actor: &str,
    p: &str,
    kind: &str,
    amount: i64,
    reference: &str,
    note: &str,
) -> Result<V> {
    if amount == 0 || !(-MAX..=MAX).contains(&amount) {
        return Err(Error::invalid("无效的交易金额"));
    }
    if db.execute("UPDATE wallets SET balance=balance+?1,version=version+1 WHERE project=?2 AND balance+?1 BETWEEN held AND ?3",params![amount,p,MAX])?!=1{
        return Err(Error::new(402,"insufficient_balance","余额不足、已超限或尚未启用"))
    }
    let state = wallet(db, p)?;
    db.execute("INSERT INTO movements(project,at,actor,kind,amount,balance,ref,note) VALUES (?,?,?,?,?,?,?,?)",params![p,now(),actor,kind,amount,state["balance"].as_i64(),reference,note])?;
    db.audit(
        actor,
        &format!("wallet.{kind}"),
        p,
        json!({"amount":money::usd(amount),"ref":reference}),
    )?;
    Ok(state)
}
pub fn positive(v: &V) -> Result<i64> {
    money::budget(v)?
        .filter(|&v| v > 0)
        .ok_or_else(|| Error::invalid("请输入大于零的金额"))
}
pub fn adjust(db: &Store, s: &Session, d: &V) -> Result<V> {
    crate::finance::adjust(db, s, d)
}
pub(crate) fn optional_intent(d: &V) -> Result<Option<&str>> {
    if d.get("intent").is_some() {
        Ok(Some(intent(d)?))
    } else {
        Ok(None)
    }
}
fn intent(d: &V) -> Result<&str> {
    let s = text(d, "intent", 72)?;
    if s.len() < 16
        || !s
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
    {
        return Err(Error::invalid("订单标识无效，请重新打开"));
    }
    Ok(s)
}
pub fn deposits(db: &Store, s: &Session) -> Result<V> {
    Ok(json!(db.all("SELECT d.id,d.project,d.applicant,u.name applicantName,d.created,d.updated,d.amount,d.method,d.status,d.note,d.decision FROM deposits d JOIN users u ON u.id=d.applicant WHERE ? OR (d.applicant=? AND d.project=?) ORDER BY d.created DESC LIMIT 300",params![s.is_admin(),s.id,s.project])?))
}
pub fn deposit(db: &Store, s: &Session, d: &V, mode: Option<&str>) -> Result<V> {
    s.edit()?;
    let project = text(d, "project", 128)?;
    s.scope(project)?;
    usable(db, project)?;
    let policy = policy(db, project)?;
    let method = match mode {
        Some(provider) if policy["checkout"] == true && policy["provider"] == provider => {
            if provider == "live" {
                "stripe"
            } else {
                "test"
            }
        }
        None if policy["requests"] == true => "manual",
        _ => return Err(Error::forbidden()),
    };
    let intent = intent(d)?;
    let amount = positive(&d["amount"])?;
    if !(1_000_000_000..=10_000_000_000_000).contains(&amount) || amount % 10_000_000 != 0 {
        return Err(Error::invalid("充值申请为 1 至 10000 USD，最多两位小数"));
    }
    let note = if mode.is_some() {
        ""
    } else {
        text(d, "note", 240)?
    };
    if let Some(row) = db.find(
        "SELECT id,project,status,amount,note,method FROM deposits WHERE applicant=? AND intent=?",
        params![s.id, intent],
    )? {
        if row["amount"] != amount
            || row["project"] != project
            || row["note"] != note
            || row["method"] != method
        {
            return Err(Error::conflict());
        }
        return Ok(json!({"id":row["id"],"repeated":true,"status":row["status"]}));
    }
    if db.scalar(
        "SELECT count(*) FROM deposits WHERE applicant=? AND created>?",
        params![s.id, now() - 86400000],
    )? >= 30
    {
        return Err(Error::new(429, "rate_limit", "今日充值申请过多"));
    }
    if db.scalar("SELECT count(*) FROM deposits WHERE applicant=? AND (status='pending' OR (status='checkout' AND created>?))",params![s.id,now()-86400000])?>=10{return Err(Error::new(429,"pending_orders","未完成订单过多"))}
    let id = id(if mode.is_none() { "dep" } else { "nco" });
    let status = if mode.is_none() {
        "pending"
    } else {
        "checkout"
    };
    let t = now();
    db.execute("INSERT INTO deposits(id,project,applicant,intent,created,updated,amount,method,status,note) VALUES(?,?,?,?,?,?,?,?,?,?)",params![id,project,s.id,intent,t,t,amount,method,status,note])?;
    db.audit(
        &s.name,
        "order.create",
        &id,
        json!({"project":project,"amount":money::usd(amount)}),
    )?;
    Ok(json!({"id":id,"status":status}))
}
pub fn decide(db: &Store, s: &Session, d: &V) -> Result<V> {
    if d["status"] != "cancelled" {
        s.admin()?;
    }
    crate::finance::once(db, s, "order", d, || decide_order(db, s, d, false))
}
pub(crate) fn review_deposit(db: &Store, review: crate::auth::PaymentReview<'_>) -> Result<V> {
    let (s, d) = review.into_order();
    crate::finance::once(db, s, "order", &d, || decide_order(db, s, &d, true))
}
fn decide_order(db: &Store, s: &Session, d: &V, delegated: bool) -> Result<V> {
    let id = text(d, "id", 128)?;
    let status = choice(
        text(d, "status", 16)?,
        &["settled", "declined", "cancelled"],
    )?;
    let row = db.one(
        "SELECT applicant,project,method,status,amount FROM deposits WHERE id=?",
        [id],
    )?;
    if row["method"] != "manual" || row["status"] != "pending" {
        return Err(Error::conflict());
    }
    let note = if status == "cancelled" {
        if row["applicant"] != s.id {
            return Err(Error::forbidden());
        }
        "用户撤销"
    } else {
        if delegated {
            if row["applicant"] == s.id || row["project"] == s.project() {
                return Err(Error::forbidden());
            }
        } else {
            s.admin()?;
        }
        text(d, "decision", 240)?
    };
    if status == "settled" {
        if d["expected"] != row["amount"] || d["project"] != row["project"] {
            return Err(Error::conflict());
        }
        let p = text(d, "project", 128)?;
        usable(db, p)?;
        if !db.exists("SELECT 1 FROM users WHERE id=? AND enabled=1 AND (role='admin' OR role='member' AND project=?)",params![row["applicant"].as_str(),p])?{return Err(Error::conflict())}
        if row["applicant"] == s.id
            && crate::finance::policy(db)?["threshold"]
                .as_i64()
                .is_some_and(|min| row["amount"].as_i64().is_some_and(|a| a >= min))
        {
            return Err(Error::new(
                403,
                "second_reviewer",
                "达到双人复核金额，请其他管理员确认到账",
            ));
        }
        let proof = crate::finance::evidence(d)?;
        crate::finance::reserve_proof(db, proof.as_deref(), id)?;
        post(
            db,
            &s.name,
            p,
            "deposit",
            row["amount"].as_i64().unwrap(),
            id,
            note,
        )?;
    }
    db.execute(
        "UPDATE deposits SET status=?,decision=?,updated=? WHERE id=? AND status='pending'",
        params![status, note, now(), id],
    )?;
    db.audit(
        &s.name,
        &format!("order.{status}"),
        id,
        json!({"project":row["project"],"amount":row["amount"]}),
    )?;
    Ok(json!({"id":id,"status":status}))
}
pub fn purchase(db: &Store, s: &Session, d: &V, preview: bool) -> Result<V> {
    s.edit()?;
    let project = text(d, "project", 128)?;
    s.scope(project)?;
    usable(db, project)?;
    let plan = text(d, "plan", 128)?;
    let rule = policy(db, project)?;
    if !s.is_admin() && rule["plans"] != true {
        return Err(Error::forbidden());
    }
    let intent = if preview { "" } else { intent(d)? };
    if !preview&&let Some(existing)=db.find("SELECT s.id,s.plan,s.project,b.amount FROM purchases b JOIN subscriptions s ON s.id=b.id WHERE buyer=? AND intent=?",params![s.id,intent])?{
        if existing["project"]!=project||existing["plan"]!=plan||existing["amount"]!=d["amount"]{return Err(Error::conflict())}
        return Ok(json!({"id":existing["id"],"amount":existing["amount"],"repeated":true}))
    }
    if rule["billing"] == "wallet" {
        return Err(Error::invalid("该项目仅用余额，套餐无法抵扣"));
    }
    let template = db.one(
        "SELECT version,terms AS 'terms:json' FROM plans WHERE enabled=1 AND id=?",
        [plan],
    )?;
    if template["version"] != d["planVersion"] {
        return Err(Error::conflict());
    }
    let price = template["terms"]["price"]
        .as_i64()
        .filter(|&x| x > 0)
        .ok_or_else(Error::conflict)?;
    let w = wallet(db, project)?;
    let schedule = db
        .find(
            "SELECT version,fallback FROM schedules WHERE project=?",
            [project],
        )?
        .unwrap_or(json!({"version":0,"fallback":"base"}));
    let mut guard = json!({"version":schedule["version"],"project":project,"plan":plan,"planVersion":template["version"],"walletVersion":w["version"],"policyVersion":rule["version"],"projectVersion":db.scalar("SELECT version FROM projects WHERE id=?",[project])?,"amount":price});
    let order = json!({"project":project,"plan":plan,"planVersion":template["version"],"version":schedule["version"],"fallback":schedule["fallback"],"note":"项目余额自助购买"});
    if preview {
        guard["available"] = w["available"].clone();
        guard["terms"] = plans::assign(db, &s.name, &order, "preview")?;
        return Ok(guard);
    }
    if d["confirmed"] != true || guard.as_object().unwrap().iter().any(|(k, v)| d[k] != *v) {
        return Err(Error::conflict());
    }
    let record = plans::assign(db, &s.name, &order, "assign")?;
    // A queued purchase may have become immediate while the buyer was reading
    // the preview. Re-confirm instead of unexpectedly losing the return window.
    if d["terms"]["queued"] == true
        && (record["queued"] != true || record["starts"] != d["terms"]["starts"])
    {
        return Err(Error::new(
            409,
            "schedule_changed",
            "生效时间已变化，请重新核对订单",
        ));
    }
    let sid = record["id"].as_str().unwrap();
    post(db, &s.name, project, "purchase", -price, sid, "购买套餐")?;
    db.execute(
        "INSERT INTO purchases VALUES(?,?,?,?)",
        params![sid, s.id, intent, price],
    )?;
    Ok(json!({"id":sid,"amount":price,"terms":record}))
}
pub fn issue(db: &Store, s: &Session, d: &V, invite: bool) -> Result<V> {
    s.admin()?;
    if !d["project"].is_null() && !d["project"].is_string() {
        return Err(Error::invalid("项目标识无效"));
    }
    let p = d["project"].as_str().filter(|p| !p.is_empty());
    if let Some(p) = p
        && !db.exists("SELECT 1 FROM projects WHERE id=? AND enabled", [p])?
    {
        return Err(Error::missing());
    }
    let t = now();
    if invite {
        let project = p.ok_or_else(|| Error::invalid("请选择项目"))?;
        let role = choice(text(d, "role", 16)?, &["member", "viewer"])?;
        let expires = t + number(d, "hours", 48, 1, 168)? * 3600000;
        let raw = format!("ni_{}", token());
        let code = id("invite");
        db.execute(
            "INSERT INTO invitations(id,project,role,hash,created,expires) VALUES(?,?,?,?,?,?)",
            params![code, project, role, sha(&raw), t, expires],
        )?;
        db.audit(
            &s.name,
            "invite.create",
            &code,
            json!({"project":project,"role":role,"expires":expires}),
        )?;
        return Ok(json!({"id":code,"token":raw,"expires":expires}));
    }
    crate::finance::vouchers::issue(db, s, d, p)
}
pub fn revoke(db: &Store, s: &Session, id: &str, invite: bool) -> Result<V> {
    s.admin()?;
    let sql = if invite {
        "UPDATE invitations SET revoked=? WHERE id=? AND revoked IS NULL AND used IS NULL"
    } else {
        "UPDATE vouchers SET revoked=? WHERE id=? AND revoked IS NULL AND claimed IS NULL"
    };
    if db.execute(sql, params![now(), id])? != 1 {
        return Err(Error::conflict());
    }
    db.audit(
        &s.name,
        if invite {
            "invite.revoke"
        } else {
            "voucher.revoke"
        },
        id,
        json!({}),
    )?;
    Ok(json!({"ok":true}))
}
pub fn redeem(db: &Store, s: &Session, d: &V) -> Result<V> {
    s.edit()?;
    let p = text(d, "project", 128)?;
    s.scope(p)?;
    crate::finance::once(db, s, "redeem", d, || claim(db, s, d, p))
}
fn claim(db: &Store, s: &Session, d: &V, p: &str) -> Result<V> {
    usable(db, p)?;
    let voucher=db.find("SELECT id,amount FROM vouchers WHERE hash=? AND claimed IS NULL AND revoked IS NULL AND expires>? AND (project IS NULL OR project=?)",params![sha(text(d,"token",100)?),now(),p])?.ok_or_else(||Error::new(400,"invalid_voucher","兑换码无效、已过期或已使用"))?;
    let id = voucher["id"].as_str().unwrap();
    let amount = voucher["amount"].as_i64().unwrap();
    db.execute(
        "UPDATE vouchers SET claimed=?,claimant=?,target=? WHERE id=?",
        params![now(), s.id, p, id],
    )?;
    let balance = post(db, &s.name, p, "voucher", amount, id, "兑换入账")?;
    Ok(json!({"amount":amount,"available":balance["available"]}))
}
pub fn accept(db: &Store, mode: &str, raw: &str, name: &str, hash: &str) -> Result<String> {
    let t = now();
    let uid = id("u");
    if mode == "join" {
        let invite=db.find("SELECT i.id,i.role,i.project FROM invitations i JOIN projects p ON p.id=i.project WHERE p.enabled AND i.hash=? AND i.revoked IS NULL AND i.used IS NULL AND i.expires>?",params![sha(raw),t])?.ok_or_else(||Error::new(403,"invalid_invitation","邀请已失效或已使用"))?;
        db.execute(
            "INSERT INTO users VALUES(?,?,?,?,?,1,?)",
            params![
                uid,
                name,
                hash,
                invite["role"].as_str(),
                invite["project"].as_str(),
                t
            ],
        )?;
        db.execute(
            "UPDATE invitations SET used=?,member=? WHERE id=?",
            params![t, uid, invite["id"].as_str()],
        )?;
        db.audit(
            name,
            "invite.accept",
            &uid,
            json!({"project":invite["project"]}),
        )?;
    } else {
        let (inviter, program) = crate::rewards::lookup(db, raw)?;
        let project = access::save_project(
            db,
            name,
            None,
            &json!({"name":format!("个人项目 · {name} · {}",&uid[2..7]),"budget":money::usd(program["monthly"].as_i64().unwrap_or(0)),"models":program["models"],"rpm":30,"parallel":2,"prepaid":true,"enabled":false}),
        )?;
        let pid = project["id"].as_str().unwrap();
        db.execute(
            "INSERT INTO users VALUES(?,?,?,'member',?,1,?)",
            params![uid, name, hash, pid, t],
        )?;
        let rid = id("ref");
        db.execute(
            "INSERT INTO referrals VALUES(?,?,?,?,?,NULL,'pending',?,?)",
            params![
                rid,
                inviter,
                uid,
                pid,
                t,
                program["gift"].as_i64(),
                program["bonus"].as_i64()
            ],
        )?;
        db.audit(name, "referral.apply", &rid, json!({"project":pid}))?;
    }
    Ok(uid)
}
