//! Operator controls. All writes are part of the same transaction as their
//! journal entries. Additive tables keep the original v16 ledger and exports.
use crate::{
    auth::Session,
    catalog::revision,
    commerce::{self, positive},
    crypto::{id, sha},
    db::{Store, now},
    error::{Error, Result, choice, number, text},
    filters::{field, integer},
    money::{self, MAX},
    server::Query,
};
use rusqlite::params;
use serde_json::{Value as V, json};

pub fn ensure(db: &Store) -> Result<()> {
    db.execute_batch("
 CREATE TABLE IF NOT EXISTS finance_adjustments(
   id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id),
   actor TEXT NOT NULL REFERENCES users(id),intent TEXT, direction TEXT NOT NULL CHECK(direction IN ('credit','debit')),
   amount INTEGER NOT NULL CHECK(amount>0),note TEXT NOT NULL, created INTEGER NOT NULL,
   status TEXT NOT NULL CHECK(status IN ('pending','settled','declined','cancelled')),
   reviewer TEXT REFERENCES users(id),decision TEXT NOT NULL DEFAULT '',updated INTEGER NOT NULL,
   proof TEXT, UNIQUE(actor,intent)
 ) STRICT;
 CREATE INDEX IF NOT EXISTS finance_adjustment_time ON finance_adjustments(status,created DESC);
 CREATE INDEX IF NOT EXISTS finance_adjustment_project ON finance_adjustments(project,created DESC);
 CREATE TABLE IF NOT EXISTS finance_evidence(
   digest TEXT PRIMARY KEY,ref TEXT NOT NULL UNIQUE,at INTEGER NOT NULL
 ) STRICT;
 CREATE TABLE IF NOT EXISTS finance_actions(
   actor TEXT NOT NULL REFERENCES users(id),kind TEXT NOT NULL,intent TEXT NOT NULL,
   digest TEXT NOT NULL, result TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(actor,kind,intent)
 ) STRICT, WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS finance_batches(
   id TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES users(id),intent TEXT,
   label TEXT NOT NULL,project TEXT REFERENCES projects(id),amount INTEGER NOT NULL,
   count INTEGER NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,UNIQUE(actor,intent)
 ) STRICT;
 CREATE INDEX IF NOT EXISTS finance_batch_time ON finance_batches(created DESC);
 CREATE TABLE IF NOT EXISTS finance_codes(
   voucher TEXT PRIMARY KEY REFERENCES vouchers(id),batch TEXT NOT NULL REFERENCES finance_batches(id)
 ) STRICT, WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS finance_batch_codes ON finance_codes(batch);
 CREATE TABLE IF NOT EXISTS finance_returns(
   subscription TEXT PRIMARY KEY REFERENCES purchases(id),
   project TEXT NOT NULL REFERENCES projects(id), actor TEXT NOT NULL,
   amount INTEGER NOT NULL CHECK(amount>0),at INTEGER NOT NULL
 ) STRICT;
 CREATE UNIQUE INDEX IF NOT EXISTS finance_return_credit ON movements(ref) WHERE kind='plan_return';
 CREATE INDEX IF NOT EXISTS finance_voucher_credit ON movements(ref) WHERE kind='voucher';
 CREATE INDEX IF NOT EXISTS finance_adjustment_ref ON movements(ref) WHERE kind IN ('credit','debit');
 ")?;
    creem::ensure(db)?;
    Ok(())
}

pub fn read(db: &Store, s: &Session, p: &str, q: &Query) -> Result<V> {
    if p == "finance/orders" {
        return orders(db, s, q);
    }
    if p == "finance/summary" {
        return summary::read(db, s, q);
    }
    s.admin()?;
    match p {
        "finance/adjustments" => adjustments(db, s, q),
        "finance/vouchers" => vouchers::list(db, q),
        _ => Err(Error::missing()),
    }
}
pub fn write(db: &Store, s: &Session, p: &str, d: &V) -> Result<V> {
    s.admin()?;
    match p {
        "finance/policy" => configure(db, s, d),
        "finance/decide" => decide(db, s, d),
        "finance/void" => once(db, s, "void", d, || vouchers::void(db, s, d)),
        _ => Err(Error::missing()),
    }
}

#[path = "finance_creem.rs"]
pub mod creem;
#[path = "finance_epay.rs"]
pub mod epay;
#[path = "finance_verify.rs"]
mod ledger_checks;
pub use ledger_checks::verify;

#[path = "finance_returns.rs"]
mod returns;
pub use returns::{queued, return_plan, stop_returns};

#[path = "finance_summary.rs"]
mod summary;
pub use summary::totals;
#[path = "finance_vouchers.rs"]
pub mod vouchers;

fn search(q: &Query) -> Result<Option<&str>> {
    let term = field(q, "q").map(str::trim).filter(|s| !s.is_empty());
    if term.is_some_and(|s| s.chars().count() > 100 || s.chars().any(char::is_control)) {
        return Err(Error::invalid("搜索词最多 100 字"));
    }
    Ok(term)
}

// One action can be acknowledged many times. Store only the canonical digest
// and the redacted result, never a voucher, payment token, or raw receipt.
pub fn once(
    db: &Store,
    s: &Session,
    kind: &str,
    d: &V,
    execute: impl FnOnce() -> Result<V>,
) -> Result<V> {
    let Some(intent) = commerce::optional_intent(d)? else {
        return execute();
    };
    let digest = sha(&d.to_string());
    if let Some(entry)=db.find("SELECT digest,result AS 'result:json' FROM finance_actions WHERE actor=? AND kind=? AND intent=?",params![s.id,kind,intent])?{
    if entry["digest"]!=digest {return Err(Error::conflict());}
    let mut out=entry["result"].clone();
    out["repeated"]=json!(true);
    return Ok(out)
 }
    let out = execute()?;
    db.execute(
        "INSERT INTO finance_actions VALUES(?,?,?,?,?,?)",
        params![s.id, kind, intent, digest, out.to_string(), now()],
    )?;
    Ok(out)
}
fn orders(db: &Store, s: &Session, q: &Query) -> Result<V> {
    let project = field(q, "project").or(if s.is_admin() {
        None
    } else {
        Some(s.project())
    });
    if let Some(p) = project {
        s.scope(p)?;
    }
    let applicant = if s.is_admin() && field(q, "mine") != Some("1") {
        None
    } else {
        Some(s.id.as_str())
    };
    let status = field(q, "status");
    if let Some(value) = status {
        choice(
            value,
            &[
                "open",
                "recovery",
                "pending",
                "review",
                "settled",
                "declined",
                "cancelled",
                "checkout",
                "test",
                "expired",
            ],
        )?;
    }
    let method = field(q, "method");
    if let Some(value) = method {
        choice(
            value,
            &[
                "manual",
                "test",
                "stripe",
                "creem",
                "creem_test",
                "epay",
                "epay_test",
            ],
        )?;
    }
    let term = search(q)?;
    let order = field(q, "id");
    let page = integer(q, "page", 1, 100000)?;
    let period = crate::filters::period(q, db.zone, now(), "all")?;
    let mut rows=db.all("SELECT d.id,d.project,d.applicant,u.name applicantName,d.created,d.updated,d.amount,d.method,d.status,d.note,d.decision,
 coalesce(c.price,e.value->>'price') price,CASE WHEN e.key IS NULL THEN c.currency ELSE 'CNY' END currency,
 coalesce(c.credit,e.value->>'credit') credit,coalesce(c.bonus,e.value->>'bonus') bonus,
 e.value->>'payType' payType,e.value->>'issue' epayIssue,e.value->>'refund' epayRefund,c.paid,c.paid_currency paidCurrency,c.state AS checkoutState,(d.remote IS NOT NULL) AS 'hasCheckout:bool',
 (d.status='review' AND EXISTS(SELECT 1 FROM config WHERE key='backup:payment:'||d.id)) AS 'recovery:bool',
 (SELECT count(*) FROM finance_creem_cases f WHERE f.deposit=d.id AND f.status='open')+coalesce(e.value->>'caseOpen',0) openCases
 FROM deposits d JOIN users u ON u.id=d.applicant JOIN projects p ON d.project=p.id LEFT JOIN finance_creem_orders c ON c.deposit=d.id LEFT JOIN config e ON e.key='epay:order:'||d.id
 WHERE (?1 IS NULL OR d.project=?1) AND (?2 IS NULL OR d.applicant=?2)
 AND (?3 IS NULL OR d.status=?3 OR (?3='recovery' AND d.status='review' AND EXISTS(SELECT 1 FROM config WHERE key='backup:payment:'||d.id)) OR (?3='open' AND (e.value->>'caseOpen'=1 OR d.status IN ('pending','review') OR EXISTS(SELECT 1 FROM finance_creem_cases f WHERE f.deposit=d.id AND f.status='open'))))
 AND (?4 IS NULL OR d.method=?4)
 AND (?5 IS NULL OR instr(lower(d.id||' '||u.name||' '||p.name||' '||d.note),lower(?5))>0)
 AND (?6 IS NULL OR d.id=?6) AND d.created>=?7 AND d.created<?8
 ORDER BY d.created DESC,d.id DESC LIMIT 16 OFFSET ?9",
 params![project,applicant,status,method,term,order,period.start,period.end,(page-1)*15])?;
    let more = rows.len() > 15;
    rows.truncate(15);
    if s.is_admin()
        && let Some(order) = order
        && let Some(row) = rows.first_mut()
        && matches!(row["method"].as_str(), Some("creem" | "creem_test"))
    {
        row["cases"]=json!(db.all("SELECT id,kind,created,amount,currency,remote,status,reviewed,decision FROM finance_creem_cases WHERE deposit=? ORDER BY status='open' DESC,created DESC LIMIT 50",[order])?);
        row["merchantOrder"] = db
            .find(
                "SELECT merchant_order merchant FROM finance_creem_orders WHERE deposit=?",
                [order],
            )?
            .map_or(V::Null, |o| o["merchant"].clone());
    }
    if s.is_admin()
        && let Some(min) = policy(db)?["threshold"].as_i64()
    {
        for row in &mut rows {
            row["requiresOther"] = json!(
                row["method"] == "manual"
                    && row["applicant"] == s.id
                    && row["amount"].as_i64().is_some_and(|amount| amount >= min)
            );
        }
    }
    Ok(json!({"rows":rows,"more":more}))
}

const POLICY: &str = "finance:adjustment-policy";
pub fn policy(db: &Store) -> Result<V> {
    let v = db.setting(POLICY)?;
    Ok(if v.is_object() {
        v
    } else {
        json!({"version":0,"threshold":null})
    })
}
fn admins(db: &Store) -> Result<i64> {
    db.scalar(
        "SELECT count(*) FROM users WHERE enabled AND role='admin'",
        [],
    )
}
fn configure(db: &Store, s: &Session, d: &V) -> Result<V> {
    let old = policy(db)?;
    revision(&old, d)?;
    let version = old["version"].as_i64().unwrap_or_default() + 1;
    let action = choice(text(d, "action", 16)?, &["propose", "approve", "discard"])?;
    let mut next = old.clone();
    if action == "propose" {
        if !old["pending"].is_null() {
            return Err(Error::conflict());
        }
        let threshold = if d.get("threshold") == Some(&V::Null) {
            None
        } else {
            Some(positive(&d["threshold"])?)
        };
        if threshold.is_some() && admins(db)? < 2 {
            return Err(Error::invalid("启用双人复核至少需要两位在用管理员"));
        }
        if old["threshold"] == json!(threshold) {
            return Err(Error::invalid("复核策略没有变化"));
        }
        if old["threshold"].is_null() {
            next["threshold"] = json!(threshold);
        } else {
            next["pending"] =
                json!({"proposer":s.id,"name":s.name,"threshold":threshold,"at":now()});
        }
    } else {
        if old["pending"].is_null() {
            return Err(Error::conflict());
        }
        if action == "approve" {
            if old["pending"]["proposer"] == s.id {
                return Err(Error::forbidden());
            }
            require_admin(db, &old["pending"]["proposer"])?;
            next["threshold"] = old["pending"]["threshold"].clone();
        }
        next["pending"] = V::Null;
    }
    next["version"] = json!(version);
    db.set(POLICY, &next)?;
    db.audit(
        &s.name,
        &format!("finance.policy.{action}"),
        POLICY,
        next.clone(),
    )?;
    Ok(next)
}
fn require_admin(db: &Store, uid: &V) -> Result<()> {
    if !db.exists(
        "SELECT 1 FROM users WHERE enabled AND role='admin' AND id=?",
        [uid.as_str()],
    )? {
        return Err(Error::new(
            409,
            "actor_inactive",
            "提交人已失去管理权限，请驳回该操作",
        ));
    }
    Ok(())
}
pub fn evidence(d: &V) -> Result<Option<String>> {
    if d.get("reference").is_none() || d["reference"] == "" {
        return Ok(None);
    }
    let value = text(d, "reference", 96)?
        .replace(char::is_whitespace, "")
        .to_uppercase();
    if value.chars().count() < 5 {
        return Err(Error::invalid("外部流水号至少 5 个字符"));
    }
    Ok(Some(sha(&value)))
}
pub fn reserve_proof(db: &Store, key: Option<&str>, reference: &str) -> Result<()> {
    if let Some(key) = key
        && db.execute(
            "INSERT INTO finance_evidence VALUES(?,?,?) ON CONFLICT(digest) DO NOTHING",
            params![key, reference, now()],
        )? != 1
    {
        return Err(Error::new(
            409,
            "duplicate_reference",
            "该外部流水号已使用，请先核对原单",
        ));
    }
    Ok(())
}
fn signed(direction: &str, amount: i64) -> i64 {
    if direction == "credit" {
        amount
    } else {
        -amount
    }
}
fn check_funds(wallet: &V, amount: i64) -> Result<()> {
    let after = wallet["balance"].as_i64().ok_or_else(Error::internal)? + amount;
    if !(wallet["held"].as_i64().ok_or_else(Error::internal)?..=MAX).contains(&after) {
        return Err(Error::new(
            402,
            "insufficient_balance",
            "调整后余额低于预留金额或超过钱包上限",
        ));
    }
    Ok(())
}
fn response(db: &Store, p: &str, rid: &str, status: &str, repeated: bool) -> Result<V> {
    let mut result = commerce::wallet(db, p)?;
    result["id"] = json!(rid);
    result["status"] = json!(status);
    result["repeated"] = json!(repeated);
    Ok(result)
}
pub fn adjust(db: &Store, s: &Session, d: &V) -> Result<V> {
    adjust_with_review(db, s, d, false)
}
/// A bulk credit can tighten the review threshold. Clients cannot relax it.
pub(crate) fn adjust_with_review(db: &Store, s: &Session, d: &V, batch_review: bool) -> Result<V> {
    s.admin()?;
    let p = text(d, "project", 128)?;
    let amount = positive(&d["amount"])?;
    let direction = choice(text(d, "direction", 10)?, &["credit", "debit"])?;
    let note = text(d, "note", 240)?;
    let proof = evidence(d)?;
    let intent = commerce::optional_intent(d)?;
    // Replays refer to the original adjustment, even when a later movement has
    // advanced the wallet revision. A new request must still match that revision.
    if let Some(key)=intent && let Some(row)=db.find("SELECT id,project,amount,direction,note,status,proof FROM finance_adjustments WHERE actor=? AND intent=?",params![s.id,key])?{
    if row["project"]!=p||row["amount"]!=amount||row["direction"]!=direction||row["note"]!=note||row["proof"].as_str()!=proof.as_deref(){return Err(Error::conflict());}
    return response(db,p,text(&row,"id",128)?,text(&row,"status",16)?,true);
 }
    let w = commerce::wallet(db, p)?;
    revision(&w, d)?;
    check_funds(&w, signed(direction, amount))?;
    let rule = policy(db)?;
    if d.get("policyVersion").is_some() && d["policyVersion"] != rule["version"] {
        return Err(Error::conflict());
    }
    let review = batch_review || rule["threshold"].as_i64().is_some_and(|v| amount >= v);
    if review && intent.is_none() {
        return Err(Error::invalid("双人复核需要一次性操作标识，请更新客户端"));
    }
    if review && admins(db)? < 2 {
        return Err(Error::new(
            409,
            "reviewer_required",
            "需要另一位在用管理员复核",
        ));
    }
    let status = if review { "pending" } else { "settled" };
    let rid = id("adj");
    let ts = now();
    reserve_proof(db, proof.as_deref(), &rid)?;
    db.execute("INSERT INTO finance_adjustments(id,project,actor,intent,direction,amount,note,created,status,updated,proof) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    params![rid,p,s.id,intent,direction,amount,note,ts,status,ts,proof])?;
    if !review {
        commerce::post(
            db,
            &s.name,
            p,
            direction,
            signed(direction, amount),
            &rid,
            note,
        )?;
    }
    db.audit(&s.name,"finance.adjust",&rid,json!({"project":p,"status":status,"direction":direction,"amount":money::usd(amount),"reference":proof.is_some()}))?;
    response(db, p, &rid, status, false)
}
fn decide(db: &Store, s: &Session, d: &V) -> Result<V> {
    let rid = text(d, "id", 128)?;
    let row=db.one("SELECT project,actor,direction,amount,status,note,reviewer,decision FROM finance_adjustments WHERE id=?",[rid])?;
    let status = choice(
        text(d, "status", 16)?,
        &["settled", "declined", "cancelled"],
    )?;
    let note = text(d, "decision", 240)?;
    let project = text(&row, "project", 128)?;
    let direction = text(&row, "direction", 10)?;
    let amount = number(&row, "amount", 0, 1, MAX)?;
    if (status == "cancelled") != (row["actor"] == s.id) {
        return Err(Error::forbidden());
    }
    if row["project"] != d["project"]
        || d["expected"] != row["amount"]
        || row["direction"] != d["direction"]
    {
        return Err(Error::conflict());
    }
    if row["status"] != "pending" {
        if row["status"] == status && row["reviewer"] == s.id && row["decision"] == note {
            return response(db, project, rid, status, true);
        }
        return Err(Error::conflict());
    }
    if status == "settled" {
        require_admin(db, &row["actor"])?;
        let wallet = commerce::wallet(db, project)?;
        revision(&wallet, d)?;
        check_funds(&wallet, signed(direction, amount))?;
        commerce::post(
            db,
            &s.name,
            project,
            direction,
            signed(direction, amount),
            rid,
            text(&row, "note", 240)?,
        )?;
    } else {
        db.execute("DELETE FROM finance_evidence WHERE ref=?", [rid])?;
    }
    if db.execute("UPDATE finance_adjustments SET status=?,reviewer=?,decision=?,updated=? WHERE id=? AND status='pending'",params![status,s.id,note,now(),rid])?!=1{return Err(Error::conflict());}
    db.audit(
        &s.name,
        &format!("finance.{status}"),
        rid,
        json!({"project":project,"direction":direction,"amount":money::usd(amount)}),
    )?;
    response(db, project, rid, status, false)
}
fn adjustments(db: &Store, s: &Session, q: &Query) -> Result<V> {
    if field(q, "meta") == Some("1") {
        return Ok(json!({"policy":policy(db)?,"admins":admins(db)?,"viewer":s.id}));
    }
    let term = search(q)?;
    let project = field(q, "project");
    let page = integer(q, "page", 1, 100000)?;
    let filter = field(q, "status");
    if let Some(status) = filter {
        choice(status, &["pending", "settled", "declined", "cancelled"])?;
    }
    let mut rows=db.all("SELECT a.id,a.actor,a.amount,a.project,a.direction,a.note,a.created,a.updated,a.status,a.decision,(a.proof IS NOT NULL) AS 'hasReference:bool',u.name requester,v.name reviewer,w.version,w.available FROM finance_adjustments a JOIN users u ON a.actor=u.id LEFT JOIN users v ON v.id=a.reviewer JOIN (SELECT project,version,balance-held available FROM wallets) w ON w.project=a.project WHERE (?1 IS NULL OR a.project=?1) AND (?2 IS NULL OR a.status=?2) AND (?4 IS NULL OR instr(lower(a.id||' '||a.note||' '||u.name||' '||coalesce(v.name,'')||' '||coalesce(a.decision,'')),lower(?4))>0) ORDER BY a.created DESC,a.id DESC LIMIT 16 OFFSET ?3",params![project,filter,(page-1)*15,term])?;
    let more = rows.len() > 15;
    rows.truncate(15);
    let pending=db.scalar("SELECT count(*) FROM finance_adjustments WHERE status='pending' AND (?1 IS NULL OR project=?1)",[project])?;
    Ok(
        json!({"rows":rows,"pending":pending,"more":more,"policy":policy(db)?,"admins":admins(db)?,"viewer":s.id}),
    )
}
