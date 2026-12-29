//! The original v16 backup format does not have finance tables. Never create
//! them during verification, which also runs on read-only backups.
use anyhow::{Result, ensure};
use rusqlite::Connection;

pub fn verify(db: &Connection) -> Result<()> {
    let count:i64=db.query_row("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('finance_adjustments','finance_actions','finance_evidence','finance_batches','finance_codes','finance_returns')",[],|r|r.get(0))?;
    let creem:i64=db.query_row("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('finance_creem_orders','finance_creem_cases','finance_creem_early')",[],|r|r.get(0))?;
    if creem == 0 {
        ensure!(
            !db.prepare("SELECT 1 FROM deposits WHERE method IN ('creem','creem_test') LIMIT 1")?
                .exists([])?,
            "缺少 Creem 订单快照，请检查备份"
        );
    } else {
        ensure!(
            creem == 3 && count == 6,
            "缺少 Creem 支付与复核记录表，请检查备份"
        );
    }
    if count == 0 {
        ensure!(
            !db.prepare("SELECT 1 FROM movements WHERE kind='plan_return'")?
                .exists([])?,
            "缺少套餐退回记录"
        );
        return Ok(());
    }
    ensure!(count == 6, "缺少资金复核记录表，请检查备份");
    if creem == 3 {
        let receipts="SELECT 1 FROM deposits d LEFT JOIN finance_creem_orders c ON c.deposit=d.id
            WHERE (d.method IN ('creem','creem_test') OR c.deposit IS NOT NULL) AND (
                c.deposit IS NULL OR d.amount!=c.credit+c.bonus
                OR d.method!=CASE c.mode WHEN 'live' THEN 'creem' ELSE 'creem_test' END
                OR c.state NOT IN ('new','requested','paid','blocked')
                OR (c.state='blocked')!=EXISTS(SELECT 1 FROM finance_creem_cases f WHERE f.deposit=d.id)
                OR (d.status IN ('settled','test') AND (
                    d.remote IS NULL OR c.requested IS NULL OR c.merchant_order IS NULL OR c.txn IS NULL
                    OR c.state NOT IN ('paid','blocked') OR coalesce(c.paid,0)<=0 OR c.paid_currency IS NULL
                    OR (d.status='settled')!=(c.mode='live')
                ))
            ) LIMIT 1";
        ensure!(
            !db.prepare(receipts)?.exists([])?,
            "Creem 到账记录不一致，请核对商品快照"
        );
        let cases="SELECT 1 FROM finance_creem_cases f LEFT JOIN finance_creem_orders c ON c.deposit=f.deposit
            WHERE c.state IS NOT 'blocked' OR f.status NOT IN ('open','closed') OR
            (f.status='closed' AND (f.reviewer IS NULL OR f.reviewed IS NULL OR f.decision IS NULL)) LIMIT 1";
        ensure!(!db.prepare(cases)?.exists([])?, "Creem 争议复核记录不一致");
    }
    let checks = [
        (
            "未生效套餐退回",
            "SELECT 1 FROM finance_returns r JOIN subscriptions s ON s.id=r.subscription JOIN purchases b ON b.id=r.subscription LEFT JOIN movements m ON m.ref=r.subscription AND m.kind='plan_return' WHERE s.project!=r.project OR s.cancelled IS NULL OR s.cancelled!=r.at OR s.starts<=s.cancelled OR m.id IS NULL OR m.amount!=b.amount OR r.amount!=b.amount OR m.project!=s.project OR EXISTS(SELECT 1 FROM cycles c WHERE c.subscription=r.subscription) LIMIT 1",
        ),
        (
            "套餐退回流水",
            "SELECT 1 FROM movements m WHERE kind='plan_return' AND NOT EXISTS(SELECT 1 FROM finance_returns r WHERE r.subscription=m.ref) LIMIT 1",
        ),
        // Credit movements can also be signup grants, imported balances and legacy credits.
        (
            "人工调整",
            "SELECT 1 FROM finance_adjustments a LEFT JOIN movements m ON m.ref=a.id AND m.kind IN ('credit','debit') GROUP BY a.id HAVING (a.status='settled' AND (count(m.id)!=1 OR min(m.project)!=a.project OR min(m.kind)!=a.direction OR sum(m.amount)!=CASE WHEN a.direction='credit' THEN a.amount ELSE -a.amount END)) OR (a.status!='settled' AND count(m.id)!=0) LIMIT 1",
        ),
        (
            "复核人员",
            "SELECT 1 FROM finance_adjustments a WHERE (a.status='pending' AND a.reviewer IS NOT NULL) OR (a.status='cancelled' AND a.reviewer IS NOT a.actor) OR (a.status='declined' AND a.reviewer IS NULL) OR (a.status IN ('declined','settled') AND a.reviewer=a.actor) LIMIT 1",
        ),
        (
            "流水号登记",
            "SELECT 1 FROM finance_adjustments a LEFT JOIN finance_evidence e ON e.ref=a.id WHERE a.status IN ('pending','settled') AND e.digest IS NOT a.proof LIMIT 1",
        ),
        (
            "流水号占用",
            "SELECT 1 FROM finance_evidence e WHERE NOT EXISTS(SELECT 1 FROM deposits d WHERE d.id=e.ref AND d.status='settled' AND d.method='manual') AND NOT EXISTS(SELECT 1 FROM finance_adjustments a WHERE a.id=e.ref AND a.status IN ('pending','settled') AND a.proof=e.digest) LIMIT 1",
        ),
        (
            "兑换码批次",
            "SELECT 1 FROM finance_batches b LEFT JOIN finance_codes c ON c.batch=b.id LEFT JOIN vouchers v ON v.id=c.voucher GROUP BY b.id HAVING count(v.id)!=b.count OR max(v.project IS NOT b.project OR v.amount!=b.amount OR v.created!=b.created OR v.expires!=b.expires) LIMIT 1",
        ),
        (
            "批次兑换流水",
            "SELECT 1 FROM finance_codes c JOIN vouchers v ON v.id=c.voucher LEFT JOIN movements m ON m.ref=v.id AND m.kind='voucher' GROUP BY v.id HAVING (v.claimed IS NULL AND count(m.id)!=0) OR (v.claimed IS NOT NULL AND (v.revoked IS NOT NULL OR count(m.id)!=1 OR min(m.amount)!=v.amount OR min(m.project) IS NOT v.target)) LIMIT 1",
        ),
    ];
    for (label, sql) in checks {
        ensure!(
            !db.prepare(sql)?.exists([])?,
            "{label}不一致，请核对原数据库后再迁移"
        )
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Store;
    #[test]
    fn signup_grant_is_not_a_manual_adjustment_and_forged_adjustment_is_detected() {
        let db = Store::demo("UTC").unwrap();
        db.execute_batch(
            "INSERT INTO wallets(project) VALUES('default');
    INSERT INTO users VALUES('admin','admin','none','admin','default',1,1);",
        )
        .unwrap();
        crate::commerce::post(
            &db,
            "issuer",
            "default",
            "credit",
            10,
            "signup_row",
            "welcome",
        )
        .unwrap();
        verify(&db).unwrap();
        db.execute_batch("INSERT INTO finance_adjustments(id,project,actor,direction,amount,note,created,status,updated)
      VALUES('adj_1','default','admin','credit',55,'operator',1,'settled',1);").unwrap();
        assert!(verify(&db).is_err());
        crate::commerce::post(&db, "admin", "default", "credit", 55, "adj_1", "operator").unwrap();
        verify(&db).unwrap();
        db.execute("UPDATE finance_adjustments SET amount=57", [])
            .unwrap();
        assert!(verify(&db).is_err());
    }
    #[test]
    fn legacy_archive_without_finance_tables_is_accepted() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE movements(kind TEXT); CREATE TABLE deposits(method TEXT);")
            .unwrap();
        verify(&db).unwrap();
        db.execute("INSERT INTO deposits VALUES('creem')", [])
            .unwrap();
        assert!(verify(&db).is_err());
        db.execute("DELETE FROM deposits", []).unwrap();
        db.execute("INSERT INTO movements VALUES('plan_return')", [])
            .unwrap();
        assert!(verify(&db).is_err());
    }
}
