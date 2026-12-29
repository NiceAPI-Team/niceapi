//! Fixed product offers and local order lifecycle. Persist the accepted quote
//! before contacting the provider. Updating a tier cannot reprice an old order.
use super::{environment, method, product_id};
use crate::{
    auth::Session,
    catalog::revision,
    commerce,
    crypto::id,
    db::{Store, now},
    error::{Error, Result, choice, flag, number, text},
    money::{self, MAX},
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::collections::HashSet;

fn settings(db: &Store, project: &str) -> Result<V> {
    let v = db.setting(&format!("commerce:creem:{project}"))?;
    Ok(if v.is_object() {
        v
    } else {
        json!({"version":0,"enabled":false,"tiers":[]})
    })
}
pub(super) fn catalog(db: &Store, admin: bool, project: &str, mode: Option<&str>) -> Result<V> {
    let mut v = settings(db, project)?;
    let active = mode.is_some() && mode == v["mode"].as_str() && v["enabled"] == true;
    if !admin && !active {
        return Ok(V::Null);
    }
    v["enabled"] = json!(active);
    v["mode"] = json!(mode);
    Ok(v)
}
pub(super) fn save(db: &Store, s: &Session, d: &V, mode: Option<&str>) -> Result<V> {
    s.admin()?;
    let p = text(d, "project", 128)?;
    if !db.exists("SELECT 1 FROM projects WHERE id=?", [p])? {
        return Err(Error::missing());
    }
    let prior = settings(db, p)?;
    revision(&prior, d)?;
    let enabled = flag(d, "enabled", false)?;
    if enabled && (mode.is_none() || d["mode"].as_str() != mode) {
        return Err(environment());
    }
    if enabled {
        commerce::usable(db, p)?;
    }
    let incoming = d["tiers"]
        .as_array()
        .ok_or_else(|| Error::invalid("请填写充值档位"))?;
    if (incoming.is_empty() && enabled) || incoming.len() > 12 {
        return Err(Error::invalid("开启 Creem 时请添加 1 至 12 个充值档位"));
    }
    let mut tiers = vec![];
    let mut products = HashSet::new();
    for tier in incoming {
        let name = crate::status::clean(text(tier, "name", 40)?, 40)?;
        let product = text(tier, "product", 96)?;
        if !product_id(product) || !products.insert(product) {
            return Err(Error::invalid("请使用唯一的 Creem 商品编号，以 prod_ 开头"));
        }
        let currency = choice(
            text(tier, "currency", 3)?,
            &[
                "USD", "EUR", "GBP", "CNY", "HKD", "CAD", "AUD", "JPY", "SGD",
            ],
        )?;
        let price = number(tier, "price", 0, 1, 100_000_000)?;
        if price == 0 {
            return Err(Error::invalid("商品金额必须大于 0"));
        }
        let credit = commerce::positive(&tier["credit"])?;
        let bonus = money::budget(&tier["bonus"])?.unwrap_or_default();
        if credit + bonus > MAX {
            return Err(Error::invalid("到账金额与赠额合计超过钱包上限"));
        }
        tiers.push(json!({"name":name,"product":product,"currency":currency,"price":price,"credit":credit,"bonus":bonus}))
    }
    let next = json!({"version":prior["version"].as_i64().unwrap_or_default()+1,"mode":mode,"enabled":enabled,"tiers":tiers});
    db.set(&format!("commerce:creem:{p}"), &next)?;
    db.audit(&s.name, "creem.catalog", p, next.clone())?;
    Ok(next)
}

pub(super) fn load(db: &Store, key: &str) -> Result<V> {
    db.find("SELECT d.*,c.mode,c.product,c.currency,c.price,c.credit,c.bonus,c.version,c.merchant_order,c.txn,c.requested,c.state
 FROM deposits d JOIN finance_creem_orders c ON c.deposit=d.id WHERE d.id=?",[key])?.ok_or_else(Error::forbidden)
}

fn create(db: &Store, s: &Session, d: &V, mode: &str) -> Result<String> {
    let p = text(d, "project", 128)?;
    s.scope(p)?;
    let intent =
        commerce::optional_intent(d)?.ok_or_else(|| Error::invalid("订单标识无效，请重新打开"))?;
    let product = text(d, "product", 96)?;
    if d["mode"] != mode {
        return Err(environment());
    }
    if let Some(row)=db.find("SELECT d.id,d.project,c.product,c.mode,c.version,c.currency,c.price,c.credit,c.bonus FROM deposits d LEFT JOIN finance_creem_orders c ON c.deposit=d.id WHERE d.applicant=? AND d.intent=?",params![s.id,intent])?{
   if ["project","product","mode","version","currency","price","credit","bonus"].iter().any(|k|row[*k]!=d[*k]){
      return Err(Error::conflict())
   }
   return Ok(text(&row,"id",128)?.to_owned())
 }
    commerce::usable(db, p)?;
    let list = settings(db, p)?;
    if list["enabled"] != true || list["mode"] != mode {
        return Err(environment());
    }
    revision(&list, d)?;
    let offer = list["tiers"]
        .as_array()
        .and_then(|a| a.iter().find(|v| v["product"] == product))
        .ok_or_else(Error::conflict)?;
    if ["currency", "price", "credit", "bonus"]
        .iter()
        .any(|k| offer[*k] != d[*k])
    {
        return Err(Error::new(
            409,
            "quote_changed",
            "充值档位已更新，请刷新后核对",
        ));
    }
    let credit = offer["credit"].as_i64().ok_or_else(Error::internal)?;
    let bonus = offer["bonus"].as_i64().ok_or_else(Error::internal)?;
    let total = credit + bonus;
    if commerce::wallet(db, p)?["balance"]
        .as_i64()
        .is_none_or(|v| v > MAX - total)
    {
        return Err(Error::new(409, "wallet_limit", "充值后将超过项目钱包上限"));
    }
    let now = now();
    if db.scalar("SELECT count(*) FROM deposits WHERE applicant=? AND created>?",params![s.id,now-60000])?>=10||
 db.scalar("SELECT count(*) FROM deposits WHERE applicant=? AND (status='pending' OR (status='checkout' AND created>?))",params![s.id,now-86400000])?>=10{
   return Err(Error::new(429,"pending_orders","请先处理已有充值订单"))
 }
    let key = id("nco");
    db.execute("INSERT INTO deposits(id,project,applicant,intent,created,updated,amount,method,status,note)
 VALUES(?1,?2,?3,?4,?5,?5,?6,?7,'checkout',?8)",params![key,p,s.id,intent,now,total,method(mode),offer["name"].as_str()])?;
    db.execute(
        "INSERT INTO finance_creem_orders(deposit,mode,product,currency,price,credit,bonus,version)
 VALUES(?,?,?,?,?,?,?,?)",
        params![
            key,
            mode,
            product,
            offer["currency"].as_str(),
            offer["price"].as_i64(),
            credit,
            bonus,
            list["version"].as_i64()
        ],
    )?;
    db.audit(&s.name,"creem.create",&key,json!({"project":p,"mode":mode,"credit":credit,"bonus":bonus,"price":offer["price"],"currency":offer["currency"]}))?;
    Ok(key)
}
pub(super) fn prepare(
    db: &Store,
    s: &Session,
    d: &V,
    mode: &str,
    start: bool,
) -> Result<(V, bool)> {
    s.edit()?;
    let key = if start {
        create(db, s, d, mode)?
    } else {
        text(d, "id", 128)?.to_owned()
    };
    let order = load(db, &key)?;
    if order["method"] != method(mode) || order["mode"] != mode {
        return Err(environment());
    }
    let own = order["applicant"] == s.id;
    if !s.is_admin() && (!own || order["project"] != s.project()) {
        return Err(Error::forbidden());
    }
    Ok((order, own))
}

// A lost create response is ambiguous. Never open a second checkout when
// polling status. The signed callback or an authenticated GET can still settle it.
pub(super) fn claim(db: &Store, o: &V) -> Result<bool> {
    let project = text(o, "project", 128)?;
    let current = settings(db, project)?;
    if current["enabled"] != true
        || current["mode"] != o["mode"]
        || current["version"] != o["version"]
    {
        return Err(Error::conflict());
    }
    commerce::usable(db, project)?;
    Ok(db.execute("UPDATE finance_creem_orders SET requested=?1,state='requested' WHERE deposit=?2 AND requested IS NULL AND EXISTS(SELECT 1 FROM deposits WHERE id=?2 AND remote IS NULL AND status='checkout')",params![now(),o["id"].as_str()])?==1)
}
pub(super) fn review(db: &Store, s: &Session, d: &V) -> Result<V> {
    s.admin()?;
    let case = text(d, "id", 128)?;
    let order = text(d, "order", 128)?;
    let decision = text(d, "decision", 240)?;
    if !flag(d, "confirmed", false)? {
        return Err(Error::invalid("请先核实支付服务商记录"));
    }
    let row = db.one(
        "SELECT status,reviewer,decision FROM finance_creem_cases WHERE id=? AND deposit=?",
        params![case, order],
    )?;
    if row["status"] != "open" {
        if row["reviewer"] == s.id && row["decision"] == decision {
            return Ok(json!({"id":case,"repeated":true}));
        }
        return Err(Error::conflict());
    }
    let t = now();
    db.execute("UPDATE finance_creem_cases SET status='closed',reviewer=?,reviewed=?,decision=? WHERE id=? AND status='open'",params![s.id,t,decision,case])?;
    if !db.exists(
        "SELECT 1 FROM finance_creem_cases WHERE deposit=? AND status='open'",
        [order],
    )? {
        db.execute("UPDATE deposits SET status='declined',updated=?,decision='已人工核对，未自动入账' WHERE id=? AND status='review'",params![t,order])?;
    }
    db.audit(
        &s.name,
        "creem.case.close",
        order,
        json!({"case":case,"decision":decision,"actor":s.id}),
    )?;
    Ok(json!({"id":case,"status":"closed"}))
}
