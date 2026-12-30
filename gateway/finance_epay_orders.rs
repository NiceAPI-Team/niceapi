use super::*;

fn settings(db: &Store, p: &str) -> Result<V> {
    let v = db.setting(&format!("commerce:epay:{p}"))?;
    Ok(if v.is_object() {
        v
    } else {
        json!({"version":0,"enabled":false,"methods":[],"tiers":[]})
    })
}
pub fn catalog(db: &Store, app: &App, s: &Session, p: &str) -> Result<V> {
    let mut v = settings(db, p)?;
    let pay = app.epay.as_ref();
    let enabled = pay.is_some_and(|x| v["account"] == x.account) && v["enabled"] == true;
    if !enabled && !s.is_admin() {
        return Ok(V::Null);
    }
    v.as_object_mut()
        .ok_or_else(Error::internal)?
        .remove("account");
    v["enabled"] = json!(enabled);
    v["mode"] = json!(pay.map(|x| &x.mode));
    v["gateway"] = json!(pay.map(|x| &x.gateway));
    if s.is_admin() {
        v["callback"] = json!(pay.map(|x| format!("{}/webhooks/epay", x.origin)));
    }
    Ok(v)
}
pub fn manage(db: &Store, app: &App, s: &Session, path: &str, d: &V) -> Result<V> {
    s.admin()?;
    if path == "epay/review" {
        return review(db, s, d);
    }
    let p = text(d, "project", 128)?;
    if !db.exists("SELECT 1 FROM projects WHERE id=?", [p])? {
        return Err(Error::missing());
    }
    let prior = settings(db, p)?;
    revision(&prior, d)?;
    let enabled = flag(d, "enabled", false)?;
    let pay = app.epay.as_ref();
    if enabled {
        commerce::usable(db, p)?;
        if !pay.is_some_and(|cfg| d["mode"] == cfg.mode && d["gateway"] == cfg.gateway) {
            return Err(mismatch());
        }
    }
    let mut methods = vec![];
    for v in d["methods"]
        .as_array()
        .ok_or_else(|| Error::invalid("请选择支付方式"))?
    {
        let m = choice(
            v.as_str().unwrap_or_default(),
            &["alipay", "wxpay", "qqpay"],
        )?;
        if !methods.contains(&m) {
            methods.push(m)
        }
    }
    let list = d["tiers"]
        .as_array()
        .ok_or_else(|| Error::invalid("请填写易支付档位"))?;
    if list.len() > 12 || enabled && (list.is_empty() || methods.is_empty()) {
        return Err(Error::invalid(
            "请至少选择一种支付方式，设置 1 至 12 个充值档位",
        ));
    }
    let mut tiers: Vec<V> = vec![];
    for t in list {
        let price = number(t, "price", 0, 1, 100_000_000)?;
        let credit = commerce::positive(&t["credit"])?;
        let bonus = money::budget(&t["bonus"])?.unwrap_or(0);
        if price < 1 || credit + bonus > MAX || tiers.iter().any(|v| v["price"] == price) {
            return Err(Error::invalid(
                "各档人民币金额需为正且不重复，到账金额不能超出钱包上限",
            ));
        }
        tiers.push(json!({"price":price,"credit":credit,"bonus":bonus}));
    }
    let version = prior["version"].as_i64().unwrap_or(0) + 1;
    db.set(&format!("commerce:epay:{p}"),&json!({"version":version,"enabled":enabled,"account":pay.map(|x|&x.account),"tiers":tiers,"methods":methods}))?;
    db.audit(
        &s.name,
        "epay.catalog",
        p,
        json!({"version":version,"enabled":enabled,"methods":methods,"tiers":tiers}),
    )?;
    catalog(db, app, s, p)
}
pub(super) fn load(db: &Store, id: &str, pay: &Payment) -> Result<V> {
    let mut v = db.setting(&format!("epay:order:{id}"))?;
    if v["account"] != pay.account {
        return Err(mismatch());
    }
    let row = db.one(
        "SELECT id,status,project,applicant,amount,created,method,remote FROM deposits WHERE id=?",
        [id],
    )?;
    if row["method"] != method(pay) {
        return Err(mismatch());
    }
    for (k, a) in row.as_object().ok_or_else(Error::internal)? {
        v[k] = a.clone()
    }
    Ok(v)
}
fn method(pay: &Payment) -> &'static str {
    if pay.mode == "test" {
        "epay_test"
    } else {
        "epay"
    }
}
pub(super) fn create(db: &Store, s: &Session, d: &V, pay: &Payment) -> Result<String> {
    let p = text(d, "project", 128)?;
    s.scope(p)?;
    let intent = commerce::optional_intent(d)?.ok_or_else(|| Error::invalid("请重新打开订单"))?;
    if d["mode"] != pay.mode || d["gateway"] != pay.gateway {
        return Err(mismatch());
    }
    if let Some(row) = db.find(
        "SELECT id FROM deposits WHERE applicant=? AND intent=?",
        params![s.id, intent],
    )? {
        let id = text(&row, "id", 96)?;
        let old = load(db, id, pay)?;
        if ["project", "price", "credit", "bonus", "payType", "version"]
            .iter()
            .any(|k| old[*k] != d[*k])
        {
            return Err(Error::conflict());
        }
        return Ok(id.into());
    }
    let v = settings(db, p)?;
    revision(&v, d)?;
    if v["enabled"] != true
        || v["account"] != pay.account
        || !v["methods"]
            .as_array()
            .is_some_and(|a| a.contains(&d["payType"]))
    {
        return Err(mismatch());
    }
    commerce::usable(db, p)?;
    let tier = v["tiers"]
        .as_array()
        .and_then(|a| {
            a.iter().find(|t| {
                t["price"] == d["price"] && t["credit"] == d["credit"] && t["bonus"] == d["bonus"]
            })
        })
        .ok_or_else(Error::conflict)?;
    let amount = tier["credit"].as_i64().ok_or_else(Error::internal)?
        + tier["bonus"].as_i64().ok_or_else(Error::internal)?;
    if commerce::wallet(db, p)?["balance"]
        .as_i64()
        .is_none_or(|b| b > MAX - amount)
    {
        return Err(Error::invalid("到账将超出钱包上限"));
    }
    let t = now();
    if db.scalar("SELECT count(*) FROM deposits WHERE applicant=?1 AND (created>?2 OR (status IN ('pending','checkout') AND created>?3))",params![s.id,t-60000,t-86400000])?>=10{return Err(Error::new(429,"pending_orders","请先处理已有充值订单"))}
    let id = format!("nep{}", hex_id());
    db.execute("INSERT INTO deposits(id,project,applicant,intent,created,updated,amount,method,status,note) VALUES(?1,?2,?3,?4,?5,?5,?6,?7,'checkout','易支付')",params![id,p,s.id,intent,t,amount,method(pay)])?;
    db.set(&format!("epay:order:{id}"),&json!({"account":pay.account,"payType":d["payType"],"price":tier["price"],"credit":tier["credit"],"bonus":tier["bonus"],"version":v["version"]}))?;
    db.audit(
        &s.name,
        "epay.checkout",
        &id,
        json!({"project":p,"amount":amount,"price":tier["price"],"type":d["payType"]}),
    )?;
    Ok(id)
}
fn hex_id() -> String {
    sha(&crypto::token())[..28].to_owned()
}

pub(super) fn apply(db: &Store, pay: &Payment, f: &Fields, notify: bool) -> Result<V> {
    let id = field(f, "out_trade_no")?;
    let o = load(db, id, pay)?;
    let trade = field(f, "trade_no")?;
    let remote = format!("epay:{}:{trade}", pay.account);
    let status = text(&o, "status", 24)?;
    let current = json!({"id":id,"status":status});
    let state = if notify {
        "1"
    } else {
        choice(field(f, "status")?, &["0", "1", "2", "3", "4"])?
    };
    let p = text(&o, "project", 128)?;
    let amount = o["amount"].as_i64().ok_or_else(Error::internal)?;
    if o["price"] != cents(field(f, "money")?)?
        || o["payType"] != field(f, "type")?
        || o["remote"].as_str().is_some_and(|v| v != remote)
        || db.exists(
            "SELECT 1 FROM deposits WHERE remote=? AND id!=?",
            params![remote, id],
        )?
    {
        return Err(mismatch());
    }
    if matches!(state, "0" | "4") {
        return Ok(current);
    }
    let refund = f
        .get("refundmoney")
        .filter(|v| !v.is_empty())
        .map(|v| cents(v))
        .transpose()?
        .unwrap_or(0);
    let anomaly = match state {
        "3" => Some("frozen"),
        "2" => Some("refunded"),
        _ if refund > 0 => Some("partial_refund"),
        _ => None,
    };
    let t = now();
    if let Some(kind) = anomaly {
        let k = format!("epay:order:{id}");
        let mut v = db.setting(&k)?;
        if v["issue"] != kind || v["refund"] != refund {
            v["issue"] = json!(kind);
            v["refund"] = json!(refund);
            v["caseOpen"] = json!(true);
            db.set(&k, &v)?;
            db.execute("UPDATE deposits SET status=CASE WHEN status='settled' THEN status ELSE 'review' END, updated=?, remote=?,decision='平台退款或冻结，请核对原始交易，未自动变更钱包' WHERE id=?",params![t,remote,id])?;
            db.audit(
                "epay",
                "epay.review",
                id,
                json!({"reason":kind,"refund":refund}),
            )?;
        }
        return Ok(json!({"id":id,"status":"review"}));
    }
    // A restored order remains on hold. Signed retries never override a review decision.
    if status != "checkout" {
        return Ok(current);
    }
    let valid=db.exists("SELECT 1 FROM projects p JOIN users u ON u.id=? WHERE p.id=? AND p.enabled=1 AND u.enabled=1 AND (u.role='admin' OR u.project=p.id)",params![o["applicant"].as_str(),p])?
        &&commerce::wallet(db,p)?["balance"].as_i64().is_some_and(|b|b<=MAX-amount);
    let (next, msg) = if pay.mode == "test" {
        ("test", "测试订单，未变更余额")
    } else if !valid {
        ("review", "账号、项目或余额限制已变化，请人工核对到账")
    } else {
        ("settled", "易支付已确认到账")
    };
    if db.execute("UPDATE deposits SET status=?,decision=?,remote=?,updated=? WHERE id=? AND status='checkout'",params![next,msg,remote,t,id])?!=1{return Err(Error::conflict())}
    if next == "settled" {
        commerce::post(db, "epay", p, "deposit", amount, id, "易支付充值")?;
    }
    db.audit(
        "epay",
        "epay.confirm",
        id,
        json!({"status":next,"project":p,"amount":amount}),
    )?;
    Ok(json!({"id":id,"status":next}))
}

fn review(db: &Store, s: &Session, d: &V) -> Result<V> {
    let id = text(d, "id", 96)?;
    let decision = text(d, "decision", 200)?;
    let row=db.one("SELECT status,updated,amount,project FROM deposits WHERE id=? AND method IN ('epay','epay_test')",[id])?;
    let k = format!("epay:order:{id}");
    let mut v = db.setting(&k)?;
    if !v.is_object()
        || d["updated"] != row["updated"]
        || d["amount"] != row["amount"]
        || d["project"] != row["project"]
        || !(row["status"] == "review" || v["caseOpen"] == true)
    {
        return Err(Error::conflict());
    }
    v["caseOpen"] = json!(false);
    db.set(&k, &v)?;
    db.execute("UPDATE deposits SET status=CASE WHEN status='review' THEN 'declined' ELSE status END,decision=?,updated=? WHERE id=?",params![decision,now(),id])?;
    db.execute("DELETE FROM config WHERE key='backup:payment:'||?", [id])?;
    db.audit(
        &s.name,
        "epay.review.close",
        id,
        json!({"decision":decision}),
    )?;
    Ok(json!({"id":id}))
}
