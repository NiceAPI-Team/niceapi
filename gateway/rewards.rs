use crate::{
    access,
    auth::Session,
    catalog::revision,
    commerce,
    crypto::{id, sha, token},
    db::{Store, date, now},
    error::{Error, Result, choice, flag, number, strings, text},
    money::{self, MAX},
};
use rusqlite::params;
use serde_json::{Value as V, json};

pub fn program(db: &Store) -> Result<V> {
    let v = db.setting("rewardRules")?;
    Ok(if v.is_null() {
        json!({"version":0,"daily":0,"referrals":false,"bonus":0,"gift":0,"limit":5,"capacity":100,"cap":0,"monthly":0,"models":[]})
    } else {
        v
    })
}
fn valid(db: &Store, list: &V) -> Result<bool> {
    let models = strings(list, 100)?;
    if models.is_empty() {
        return Ok(false);
    }
    for name in models {
        if !db.exists(
            "SELECT 1 FROM models WHERE name=? AND enabled=1 AND archived=0",
            [name],
        )? {
            return Ok(false);
        }
    }
    Ok(true)
}
pub fn configure(db: &Store, s: &Session, d: &V) -> Result<V> {
    s.admin()?;
    let prev = program(db)?;
    revision(&prev, d)?;
    let mut next = json!({"version":prev["version"].as_i64().unwrap_or(0)+1,"limit":number(d,"limit",5,1,500)?,"capacity":number(d,"capacity",100,1,10000)?,"models":strings(&d["models"],100)?,"referrals":flag(d,"referrals",false)?});
    for field in ["daily", "bonus", "gift", "monthly", "cap"] {
        next[field] = json!(money::budget(&d[field])?.unwrap_or(0))
    }
    let cap = next["cap"].as_i64().unwrap();
    if next["daily"].as_i64().unwrap() > cap {
        return Err(Error::invalid("月奖励池不能小于单次签到额度"));
    }
    if next["referrals"] == true {
        let sum = next["gift"].as_i64().unwrap() + next["bonus"].as_i64().unwrap();
        if !valid(db, &next["models"])?
            || d["confirmed"] != true
            || next["monthly"] == 0
            || sum < 1
            || sum > cap
        {
            return Err(Error::invalid(
                "请确认邀请注册并指定有效模型、月预算及双方奖励上限",
            ));
        }
    }
    db.set("rewardRules", &next)?;
    db.audit(&s.name, "reward.program", "site", next.clone())?;
    Ok(next)
}
fn eligible(db: &Store, user: &str) -> Result<()> {
    if !db.exists("SELECT 1 FROM users u LEFT JOIN projects p ON p.id=u.project LEFT JOIN project_rules r ON r.project=p.id WHERE u.id=? AND u.enabled AND (u.role='admin' OR (u.role='member' AND p.enabled AND (r.expires IS NULL OR r.expires>?)))",params![user,now()])?{return Err(Error::forbidden())}
    Ok(())
}
fn account(db: &Store, user: &str) -> Result<V> {
    Ok(db
        .find(
            "SELECT balance,earned,version FROM reward_accounts WHERE user=?",
            [user],
        )?
        .unwrap_or_else(|| json!({"balance":0,"earned":0,"version":0})))
}
pub fn state(db: &Store, s: &Session) -> Result<V> {
    let p = program(db)?;
    let today = date(now(), db.zone);
    let history=db.all("SELECT id,kind,day,at,amount,balance,project FROM reward_entries WHERE user=? ORDER BY id DESC LIMIT 100",[&s.id])?;
    let signed = db.exists(
        "SELECT 1 FROM reward_entries WHERE user=? AND kind='daily' AND ref=?",
        params![s.id, today],
    )?;
    let invited=db.all("SELECT r.created,r.status,r.decided,r.bonus,u.name FROM referrals r JOIN users u ON u.id=r.entrant WHERE r.inviter=? ORDER BY r.created DESC LIMIT 100",[&s.id])?;
    Ok(
        json!({"account":account(db,&s.id)?,"today":today,"signed":signed,"eligible":eligible(db,&s.id).is_ok(),"daily":p["daily"],"bonus":p["bonus"],"gift":p["gift"],"referrals":p["referrals"],"limit":p["limit"],"history":history,"invited":invited}),
    )
}
fn check_pool(db: &Store, p: &V, amount: i64, t: i64) -> Result<()> {
    let month = date(t, db.zone);
    let used = db.scalar(
        "SELECT COALESCE(sum(amount),0) FROM reward_entries WHERE amount>0 AND day>=?",
        [format!("{}-01", &month[..7])],
    )?;
    if used + amount > p["cap"].as_i64().unwrap_or(0) {
        return Err(Error::new(409, "pool_exhausted", "本月活动额度不足"));
    }
    Ok(())
}
fn grant(
    db: &Store,
    user: &str,
    kind: &str,
    amount: i64,
    reference: &str,
    project: Option<&str>,
    t: i64,
) -> Result<V> {
    db.execute(
        "INSERT OR IGNORE INTO reward_accounts(user) VALUES(?)",
        [user],
    )?;
    if db.execute("UPDATE reward_accounts SET balance=balance+?1,earned=earned+max(0,?1),version=version+1 WHERE user=?2 AND balance+?1 BETWEEN 0 AND ?3",params![amount,user,MAX])?!=1{return Err(Error::invalid("奖励余额不足或超过上限"))}
    let row = account(db, user)?;
    db.execute("INSERT INTO reward_entries(user,at,day,kind,amount,balance,ref,project) VALUES(?,?,?,?,?,?,?,?)",params![user,t,date(t,db.zone),kind,amount,row["balance"].as_i64(),reference,project])?;
    Ok(row)
}
pub fn actions(db: &Store, s: &Session, path: &str, d: &V) -> Result<V> {
    eligible(db, &s.id)?;
    let t = now();
    let p = program(db)?;
    match path {
        "rewards/daily" => {
            let today = date(t, db.zone);
            let amount = p["daily"].as_i64().unwrap_or(0);
            if amount == 0 {
                return Err(Error::new(409, "inactive", "每日签到未开放"));
            }
            if d["day"] != today || d["expected"] != amount {
                return Err(Error::conflict());
            }
            if db.exists(
                "SELECT 1 FROM reward_entries WHERE user=? AND kind='daily' AND ref=?",
                params![s.id, today],
            )? {
                return Err(Error::new(409, "already_signed", "今天已经签到了"));
            }
            check_pool(db, &p, amount, t)?;
            let mut result = grant(db, &s.id, "daily", amount, &today, None, t)?;
            result["amount"] = json!(amount);
            db.audit(
                &s.name,
                "rewards.daily",
                &s.id,
                json!({"amount":amount,"today":today}),
            )?;
            Ok(result)
        }
        "rewards/transfer" => {
            let project = text(d, "project", 128)?;
            s.scope(project)?;
            let amount = commerce::positive(&d["amount"])?;
            if !db.exists("SELECT 1 FROM projects p JOIN project_rules r ON r.project=p.id WHERE p.id=? AND p.enabled AND r.prepaid AND (r.expires IS NULL OR r.expires>?)",params![project,t])?{return Err(Error::invalid("请启用项目的预付余额"))}
            revision(&account(db, &s.id)?, d)?;
            let reference = id("reward");
            let mut result = grant(db, &s.id, "transfer", -amount, &reference, Some(project), t)?;
            result["available"] = commerce::post(
                db,
                &s.name,
                project,
                "reward",
                amount,
                &reference,
                "奖励划入",
            )?["available"]
                .clone();
            result["ref"] = json!(reference);
            Ok(result)
        }
        "referrals/link" => {
            let action = choice(text(d, "action", 15)?, &["disable", "show", "rotate"])?;
            if action == "disable" {
                db.execute("DELETE FROM referral_links WHERE owner=?", [&s.id])?;
                db.audit(&s.name, "referral.disable", &s.id, json!({}))?;
                return Ok(json!({"ok":true}));
            }
            if p["referrals"] != true {
                return Err(Error::new(409, "inactive", "邀请活动尚未开放"));
            }
            let label = format!("referral:{}", s.id);
            if action == "show"
                && let Some(row) =
                    db.find("SELECT sealed FROM referral_links WHERE owner=?", [&s.id])?
            {
                return Ok(json!({"token":db.vault.open(row["sealed"].as_str().unwrap(),&label)?}));
            }
            let value = format!("nr_{}", token());
            db.execute(
                "INSERT OR REPLACE INTO referral_links VALUES (?,?,?,?)",
                params![s.id, sha(&value), db.vault.seal(&value, &label)?, t],
            )?;
            db.audit(&s.name, "referral.link", &s.id, json!({}))?;
            Ok(json!({"token":value}))
        }
        _ => Err(Error::missing()),
    }
}
pub fn lookup(db: &Store, value: &str) -> Result<(String, V)> {
    let p = program(db)?;
    let bad = || Error::new(403, "invalid_referral", "邀请链接不可用或名额已满");
    if p["referrals"] != true || !valid(db, &p["models"])? {
        return Err(bad());
    }
    let row = db
        .find(
            "SELECT owner FROM referral_links WHERE digest=?",
            [sha(value)],
        )?
        .ok_or_else(bad)?;
    let uid = row["owner"].as_str().ok_or_else(bad)?;
    eligible(db, uid)?;
    if db.scalar(
        "SELECT count(*) FROM referrals WHERE inviter=? AND status!='declined'",
        [uid],
    )? >= p["limit"].as_i64().unwrap_or(0)
        || db.scalar(
            "SELECT count(*) FROM referrals WHERE status!='declined'",
            [],
        )? >= p["capacity"].as_i64().unwrap_or(0)
    {
        return Err(bad());
    }
    Ok((uid.into(), p))
}
pub fn decide(db: &Store, s: &Session, d: &V) -> Result<V> {
    s.admin()?;
    let status = choice(text(d, "status", 15)?, &["approved", "declined"])?;
    let rid = text(d, "id", 128)?;
    let row = db
        .find(
            "SELECT * FROM referrals WHERE id=? AND status='pending'",
            [rid],
        )?
        .ok_or_else(Error::conflict)?;
    let t = now();
    if status == "approved" {
        let p = program(db)?;
        let inviter = row["inviter"].as_str().unwrap();
        let entrant = row["entrant"].as_str().unwrap();
        let project = row["project"].as_str().unwrap();
        eligible(db, inviter)?;
        let r = access::rules(db, project)?;
        if p["referrals"] != true
            || !db.exists(
                "SELECT 1 FROM users WHERE id=? AND project=? AND role='member' AND enabled",
                params![entrant, project],
            )?
            || !valid(db, &r["models"])?
            || r["prepaid"] != true
            || p["models"].as_array().is_none_or(Vec::is_empty)
            || !strings(&r["models"], 100)?
                .iter()
                .all(|m| access::includes(&p["models"], m))
        {
            return Err(Error::conflict());
        }
        let (gift, bonus) = (
            row["gift"].as_i64().unwrap_or(0),
            row["bonus"].as_i64().unwrap_or(0),
        );
        check_pool(db, &p, gift + bonus, t)?;
        if db.execute("UPDATE projects SET enabled=1,version=version+1 WHERE id=? AND enabled=0 AND version=1 AND budget<=?",params![project,p["monthly"].as_i64()])?!=1{return Err(Error::conflict())}
        if gift > 0 {
            grant(db, entrant, "welcome", gift, rid, None, t)?;
        }
        if bonus > 0 {
            grant(db, inviter, "invite", bonus, rid, None, t)?;
        }
    }
    db.execute(
        "UPDATE referrals SET decided=?,status=? WHERE id=?",
        params![t, status, rid],
    )?;
    db.audit(
        &s.name,
        &format!("referral.{status}"),
        rid,
        json!({"project":row["project"]}),
    )?;
    Ok(json!({"ok":true}))
}
