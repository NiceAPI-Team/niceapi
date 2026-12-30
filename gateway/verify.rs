//! Full offline accounting checks for schema v16. These are intentionally
//! separate from normal startup and run against a single consistent snapshot.
use anyhow::{Result, ensure};
use rusqlite::Connection;
use serde_json::{Value as V, json};

const CHECKS:&[(&str,&str)]=&[
("服务日汇总", "SELECT 1 FROM (
 SELECT model,accountDay,1 AS n,outcome='ok' AS passed FROM requests
 WHERE endpoint NOT IN ('countMessages','countGenerate','countResponses')
   AND (outcome IN ('ok','partial') OR (outcome='failed' AND (http>=500 OR http IN (408,429))))
 UNION ALL SELECT model,accountDay,-n,-ok FROM service_daily
) GROUP BY model,accountDay HAVING sum(n)!=0 OR sum(passed)!=0 LIMIT 1"),
("请求与用量日汇总","SELECT 1 FROM (
 SELECT project,key,model,accountDay,charged,hold FROM requests
 UNION ALL SELECT project,key,model,accountDay,-charged,-hold FROM usage_daily
) GROUP BY project,key,model,accountDay HAVING sum(charged)!=0 OR sum(hold)!=0 LIMIT 1"),
("退款与收据","SELECT 1 FROM (
 SELECT r.id request,j.key seq,j.value->>'at' AS at,j.value->>'amount' amount,1 sign
 FROM requests r,json_each(r.receipt,'$.credits') j WHERE r.receipt IS NOT NULL
 UNION ALL SELECT request,seq,at,amount,-1 FROM refunds
) GROUP BY request,seq,at,amount HAVING sum(sign)!=0 LIMIT 1"),
("收据净额","SELECT 1 FROM requests r WHERE r.charged+coalesce((
 SELECT sum(f.amount) FROM refunds f WHERE f.request=r.id),0) != coalesce(r.receipt->>'amount',0) LIMIT 1"),
("钱包与资金流水","SELECT 1 FROM wallets w WHERE w.balance!=coalesce((
 SELECT sum(m.amount) FROM movements m WHERE m.project=w.project),0)
 OR w.held!=coalesce((SELECT sum(max(0,r.hold-coalesce(c.reserved,0)))
 FROM requests r JOIN reservations v ON v.request=r.id LEFT JOIN coverage c ON c.request=r.id
 WHERE v.project=w.project),0) LIMIT 1"),
("套餐归属","SELECT 1 FROM coverage c JOIN requests r ON r.id=c.request
 JOIN subscriptions s ON s.id=c.subscription WHERE r.project!=s.project OR c.reserved>r.reserved LIMIT 1"),
("套餐用量","SELECT 1 FROM (
 SELECT c.subscription,r.accountDay,r.charged,r.hold FROM coverage c JOIN requests r ON c.request=r.id
 UNION ALL SELECT subscription,accountDay,-charged,-held FROM subscription_daily
) GROUP BY subscription,accountDay HAVING sum(charged)!=0 OR sum(hold)!=0 LIMIT 1"),
("套餐抵扣","SELECT 1 FROM cycles a WHERE (a.charged,a.held)!=(
 SELECT coalesce(sum(min(r.charged,c.reserved)),0),coalesce(sum(min(r.hold,c.reserved)),0)
 FROM coverage c JOIN requests r ON r.id=c.request WHERE c.subscription=a.subscription AND c.start=a.start) LIMIT 1"),
("奖励累计","SELECT 1 FROM reward_accounts a WHERE
 balance!=(SELECT coalesce(sum(amount),0) FROM reward_entries e WHERE e.user=a.user)
 OR earned!=(SELECT coalesce(sum(amount),0) FROM reward_entries e WHERE e.user=a.user AND amount>0)
 OR version!=(SELECT count(*) FROM reward_entries e WHERE e.user=a.user) LIMIT 1"),
("个人奖励转出","SELECT 1 FROM reward_entries e LEFT JOIN reward_accounts a ON a.user=e.user
 WHERE a.user IS NULL OR (e.kind='transfer' AND NOT EXISTS(SELECT 1 FROM movements m WHERE
 m.kind='reward' AND m.ref=e.ref AND m.project=e.project AND m.amount=-e.amount)) LIMIT 1"),
("奖励转入项目","SELECT 1 FROM movements m WHERE kind='reward' AND NOT EXISTS(
 SELECT 1 FROM reward_entries e WHERE e.kind='transfer' AND e.ref=m.ref AND e.project=m.project AND e.amount=-m.amount) LIMIT 1"),
("充值订单","SELECT 1 FROM deposits d LEFT JOIN movements m ON m.ref=d.id AND m.kind='deposit'
 WHERE (status='settled' AND (m.id IS NULL OR m.project!=d.project OR m.amount!=d.amount))
 OR (status!='settled' AND m.id IS NOT NULL) LIMIT 1"),
("购买订单","SELECT 1 FROM purchases b JOIN subscriptions s ON s.id=b.id
 LEFT JOIN movements m ON m.ref=b.id AND m.kind='purchase'
 WHERE m.id IS NULL OR m.project!=s.project OR m.amount!=-b.amount LIMIT 1"),
("订单资金流水","SELECT 1 FROM movements WHERE
 (kind='deposit' AND NOT EXISTS(SELECT 1 FROM deposits WHERE id=ref)) OR
 (kind='purchase' AND NOT EXISTS(SELECT 1 FROM purchases WHERE id=ref)) LIMIT 1")
];

pub(crate) fn table(db: &Connection, name: &str) -> Result<bool> {
    Ok(db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")?
        .exists([name])?)
}

// Optional v16 features are inspected only when present. Statistics are tied
// to the database snapshot, not the verifier's clock. No identifiers, hashes,
// application text or credentials belong in the backup manifest.
fn recovery(db: &Connection) -> Result<V> {
    let count = |sql: &str| db.query_row(sql, [], |r| r.get::<_, i64>(0));
    let holds = if table(db, "token_holds")? {
        ensure!(!db.prepare("SELECT 1 FROM token_holds h JOIN requests r ON r.id=h.request WHERE h.units<0 OR h.at!=r.started LIMIT 1")?.exists([])?,"令牌容量预留与请求不一致");
        count("SELECT count(*) FROM token_holds")?
    } else {
        0
    };
    let adjustments = if table(db, "finance_adjustments")? {
        count("SELECT count(*) FROM finance_adjustments WHERE status='pending'")?
    } else {
        0
    };
    ensure!(!db.prepare("SELECT 1 FROM reservations v JOIN requests r ON r.id=v.request WHERE r.project!=v.project LIMIT 1")?.exists([])?,"余额预留归属不一致");
    ensure!(!db.prepare("SELECT 1 FROM requests WHERE reserved<0 OR hold<0 OR hold>reserved OR charged<0 LIMIT 1")?.exists([])?,"请求预留与实际扣款不一致");
    ensure!(!db.prepare("SELECT 1 FROM config c LEFT JOIN deposits d ON d.id=substr(c.key,16)
      WHERE c.key GLOB 'backup:payment:*' AND (d.id IS NULL OR c.value->>'method' IS NOT d.method OR c.value->>'project' IS NOT d.project
        OR c.value->>'amount' IS NOT d.amount OR d.status IN ('checkout','pending') OR d.method NOT IN ('stripe','test','creem','creem_test','epay','epay_test')) LIMIT 1")?.exists([])?,"恢复支付核对标记不一致");
    ensure!(!db.prepare("SELECT 1 FROM config WHERE key GLOB 'identity:github:*' GROUP BY value->>'id' HAVING count(*)>1 OR (value->>'id') IS NULL LIMIT 1")?.exists([])?,"GitHub 身份存在无效或重复绑定");
    // Before configurable providers, v16 manifests did not have an OAuth
    // entry. Keep the zero-link representation identical for those snapshots.
    let oauth = count("SELECT count(*) FROM config WHERE key GLOB 'identity:oauth:*'")?;
    if oauth != 0 {
        ensure!(!db.prepare("SELECT 1 FROM config c LEFT JOIN users u ON u.id=c.value->>'owner'
          WHERE c.key GLOB 'identity:oauth:*' AND (
            u.id IS NULL OR c.key IS NOT ('identity:oauth:'||(c.value->>'provider')||':'||u.id)
            OR json_type(c.value,'$.provider') IS NOT 'text' OR length(c.value->>'provider') NOT BETWEEN 2 AND 24
            OR json_type(c.value,'$.namespace') IS NOT 'text' OR length(c.value->>'namespace')!=64 OR (c.value->>'namespace') GLOB '*[^a-f0-9]*'
            OR json_type(c.value,'$.digest') IS NOT 'text' OR length(c.value->>'digest')!=64 OR (c.value->>'digest') GLOB '*[^a-f0-9]*'
            OR json_type(c.value,'$.link') IS NOT 'text' OR length(c.value->>'link') NOT BETWEEN 1 AND 64
          ) LIMIT 1")?.exists([])?, "团队登录身份缺失或绑定归属不一致");
        ensure!(
            !db.prepare(
                "SELECT 1 FROM config WHERE key GLOB 'identity:oauth:*'
          GROUP BY value->>'digest' HAVING count(*)>1 LIMIT 1"
            )?
            .exists([])?,
            "团队登录身份存在重复绑定"
        );
    }
    ensure!(!db.prepare(
        "SELECT 1 FROM deposits d LEFT JOIN config c ON c.key='epay:order:'||d.id
         WHERE d.method IN ('epay','epay_test') AND (
          c.key IS NULL OR d.amount IS NOT ((c.value->>'credit')+(c.value->>'bonus'))
          OR coalesce(c.value->>'credit',0)<=0 OR coalesce(c.value->>'bonus',-1)<0
          OR coalesce(c.value->>'price',0) NOT BETWEEN 1 AND 100000000
          OR coalesce(length(c.value->>'account'),0)!=64
          OR coalesce(c.value->>'payType','') NOT IN ('alipay','wxpay','qqpay')
          OR d.status NOT IN ('checkout','settled','test','review','declined')
          OR (d.remote IS NOT NULL AND instr(d.remote,'epay:'||(c.value->>'account')||':')!=1)
          OR (d.status IN ('settled','test') AND (d.remote IS NULL OR (d.status='test')!=(d.method='epay_test')))
         ) LIMIT 1"
    )?.exists([])?,"易支付订单金额、商户或模式与下单快照不一致");
    ensure!(!db.prepare(
        "SELECT 1 FROM config c WHERE c.key GLOB 'epay:order:*' AND NOT EXISTS(
        SELECT 1 FROM deposits d WHERE d.id=substr(c.key,length('epay:order:')+1) AND d.method IN ('epay','epay_test')) LIMIT 1"
    )?.exists([])?,"易支付快照缺少对应订单");
    let mut result = json!({
       "tokenHolds":holds,
       "adjustments":adjustments,
       "payments":count("SELECT count(*) FROM deposits WHERE status IN ('checkout','review') AND method IN ('stripe','test','creem','creem_test','epay','epay_test')")?,
       "manualOrders":count("SELECT count(*) FROM deposits WHERE method='manual' AND status='pending'")?,
       "applications":count("SELECT count(*) FROM config WHERE key GLOB 'identity:app:*'")?,
       "automation":count("SELECT count(*) FROM config WHERE key GLOB 'automation:token:*'")?,
       "resets":count("SELECT count(*) FROM config WHERE key GLOB 'identity:reset:*'")?,
       "github":count("SELECT count(*) FROM config WHERE key GLOB 'identity:github:*'")?
    });
    if oauth != 0 {
        result["oauth"] = json!(oauth);
    }
    Ok(result)
}

pub fn ledger(conn: &Connection) -> Result<V> {
    let txn = conn.unchecked_transaction()?;
    let version: i64 = txn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    ensure!(version == 16, "仅支持 NiceAPI SQLite v16");
    ensure!(
        txn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? == "ok",
        "SQLite 完整性检查失败"
    );
    ensure!(
        !txn.prepare("PRAGMA foreign_key_check")?.exists([])?,
        "外键检查失败"
    );
    ensure!(
        txn.prepare("SELECT 1 FROM config WHERE key='check'")?
            .exists([])?,
        "缺少主密钥校验信息"
    );
    for &(label, sql) in CHECKS {
        ensure!(
            !txn.prepare(sql)?.exists([])?,
            "{label}不一致，请核对原数据库后再迁移"
        );
    }
    crate::finance::verify(&txn)?;
    let mut result=txn.query_row("SELECT count(*),coalesce(sum(charged),0),coalesce(sum(hold),0),coalesce(sum(status='pending'),0) FROM requests",[],|r|Ok(json!({"version":version,"requests":r.get::<_,i64>(0)?,"charged":r.get::<_,i64>(1)?,"held":r.get::<_,i64>(2)?,"pending":r.get::<_,i64>(3)?})))?;
    result["recovery"] = recovery(&txn)?;
    txn.commit()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn oauth_backup_summary_is_optional_and_rejects_duplicate_or_mismatched_bindings() {
        let db = crate::db::Store::demo("UTC").unwrap();
        assert!(recovery(&db).unwrap().get("oauth").is_none());
        db.execute("INSERT INTO users VALUES('a','apollo','unused','member','default',1,0),('b','boreas','unused','viewer','default',1,0)",[]).unwrap();
        let binding = |uid: &str| json!({"provider":"studio","owner":uid,"namespace":"b".repeat(64),"digest":"a".repeat(64),"link":"link_123"});
        db.set("identity:oauth:studio:a", &binding("a")).unwrap();
        let summary = recovery(&db).unwrap();
        assert_eq!(summary["oauth"], 1);
        assert!(!summary.to_string().contains("studio"));
        db.set("identity:oauth:studio:b", &binding("b")).unwrap();
        assert!(recovery(&db).is_err());
        db.set("identity:oauth:studio:b", &json!({"provider":"studio","owner":"a","namespace":"b".repeat(64),"digest":"c".repeat(64),"link":"link_456"})).unwrap();
        assert!(recovery(&db).is_err());
    }
}
