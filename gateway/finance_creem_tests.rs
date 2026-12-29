use super::*;
use hmac::{Hmac, Mac};
use sha2::Sha256;

fn account(role: &str) -> Session {
    Session {
        id: role.into(),
        name: role.into(),
        project: Some("default".into()),
        role: role.into(),
        csrf: String::new(),
        hash: String::new(),
        expires: 0,
        created: 0,
    }
}
fn prepare(mode: &str) -> (Store, V, V) {
    let db = Store::demo("UTC").unwrap();
    db.execute_batch("INSERT INTO project_rules(project,models,rpm,parallel,prepaid) VALUES('default','[]',0,0,1);
  INSERT INTO wallets(project) VALUES('default');
  INSERT INTO users VALUES('member','member','none','member','default',1,1);
  INSERT INTO users VALUES('admin','admin','none','admin','default',1,1);").unwrap();
    let mut offer = json!({"project":"default","version":0,"mode":mode,"enabled":true,"tiers":[
       {"name":"standard","currency":"EUR","price":1200,"product":"prod_basic","credit":"15","bonus":"1.000000001"}
    ]});
    assert!(orders::save(&db, &account("member"), &offer, Some(mode)).is_err());
    orders::save(&db, &account("admin"), &offer, Some(mode)).unwrap();
    let mut request = json!({"project":"default","version":1,"mode":mode,"intent":"local_payment_000001",
     "product":"prod_basic","currency":"EUR","price":1200,"credit":15000000000_i64,"bonus":1000000001});
    let (order, own) = orders::prepare(&db, &account("member"), &request, mode, true).unwrap();
    assert!(own);
    assert!(orders::claim(&db, &order).unwrap());
    assert!(!orders::claim(&db, &order).unwrap());
    assert_eq!(
        orders::prepare(&db, &account("member"), &request, mode, true)
            .unwrap()
            .0["id"],
        order["id"]
    );
    request["price"] = json!(1);
    assert!(orders::prepare(&db, &account("member"), &request, mode, true).is_err());
    offer["version"] = json!(1);
    offer["tiers"][0]["bonus"] = json!("8");
    orders::save(&db, &account("admin"), &offer, Some(mode)).unwrap();
    let prod = if mode == "live" { "prod" } else { "test" };
    let product = json!({"mode":prod,"id":"prod_basic","price":1200,"currency":"EUR","status":"active","billing_type":"onetime"});
    validate_product(&order, &product).unwrap();
    let event = json!({"id":"evt_one","eventType":"checkout.completed","object":{
      "id":"ch_checkout","object":"checkout","mode":prod,"request_id":order["id"],"status":"completed","product":product,
      "units":1,"metadata":{"niceapi_order":order["id"]},
      "order":{"id":"ord_basic","transaction":"tran_one","type":"onetime","mode":prod,"amount":1200,"tax_amount":120,"amount_due":1320,
         "amount_paid":1320,"currency":"EUR","fx_currency":"USD","fx_amount_paid":1450,"fx_amount_due":1450,"product":"prod_basic","status":"paid"}
    }});
    (db, order, event)
}
fn balance(db: &Store) -> i64 {
    db.scalar("SELECT balance FROM wallets", []).unwrap()
}
fn callback(db: &Store, mode: &str, payload: &V) -> Result<()> {
    let raw = serde_json::to_vec(payload).unwrap();
    let mut h = Hmac::<Sha256>::new_from_slice(b"local fixture only").unwrap();
    h.update(&raw);
    let signature = format!("{:x}", h.finalize().into_bytes());
    let verified = events::signed("local fixture only", &signature, &raw)?;
    assert!(events::signed("local fixture only", &signature, b"{}").is_err());
    db.tx(|db| events::event(db, mode, &verified))
}

#[test]
fn hosted_link_and_origin_are_constrained() {
    for url in [
        "https://checkout.creem.io/ch_example",
        "https://www.creem.io/test/checkout/prod_a/ch_example",
        "https://creem.io/checkout/ch_1",
    ] {
        assert!(portal(url), "{url}");
    }
    for url in [
        "http://checkout.creem.io/ch_example",
        "https://example.org/checkout/ch_example",
        "https://creem.io.example.com/payment/ch_a",
        "https://creem.io:8888/payment/ch_1",
        "https://creem.io@outside.test/checkout/ch_1",
        "https://creem.io/redirect",
        "https://user@checkout.creem.io/ch_1",
        "https://checkout.creem.io/ch_example#bad",
    ] {
        assert!(!portal(url), "{url}");
    }
}
#[test]
fn real_signed_settlement_once_even_after_repricing_and_lookup() {
    for mode in ["test", "live"] {
        let (db, o, event) = prepare(mode);
        let wrong = if mode == "live" { "test" } else { "live" };
        assert!(callback(&db, wrong, &event).is_err());
        assert_eq!(balance(&db), 0);
        callback(&db, mode, &event).unwrap();
        callback(&db, mode, &event).unwrap();
        db.tx(|db| events::apply(db, mode, o["id"].as_str().unwrap(), &event["object"], false))
            .unwrap();
        assert_eq!(
            balance(&db),
            if mode == "test" { 0 } else { 16_000_000_001 }
        );
        let snapshot = orders::load(&db, o["id"].as_str().unwrap()).unwrap();
        assert_eq!(
            snapshot["status"],
            if mode == "test" { "test" } else { "settled" }
        );
        assert_eq!(
            db.scalar("SELECT paid FROM finance_creem_orders", [])
                .unwrap(),
            1450
        );
        crate::finance::verify(&db).unwrap();
        db.execute("UPDATE finance_creem_orders SET paid_currency=NULL", [])
            .unwrap();
        assert!(crate::finance::verify(&db).is_err());
    }
}
#[test]
fn incorrect_amount_or_discount_never_credits_even_after_resend() {
    for (field, value) in [
        ("amount", json!(1199)),
        ("currency", json!("USD")),
        ("discount_amount", json!(100)),
        ("amount_paid", json!(1)),
        ("tax_amount", json!(-1)),
        ("tax_amount", json!("120")),
        ("type", json!("recurring")),
    ] {
        let (db, _, event) = prepare("live");
        let mut malformed = event.clone();
        malformed["object"]["order"][field] = value;
        callback(&db, "live", &malformed).unwrap();
        callback(&db, "live", &event).unwrap();
        assert_eq!(balance(&db), 0);
        assert_eq!(
            db.scalar(
                "SELECT count(*) FROM finance_creem_cases WHERE kind='mismatch'",
                []
            )
            .unwrap(),
            1
        );
    }
}
#[test]
fn refund_after_capture_creates_a_review_without_overdraft() {
    let (db, o, e) = prepare("live");
    callback(&db, "live", &e).unwrap();
    let mut refund = json!({"eventType":"refund.created","id":"evt_refund1","object":{"id":"ref_1","mode":"prod","status":"succeeded",
    "refund_amount":1450,"refund_currency":"USD","transaction":{"id":"tran_one","order":"ord_basic"},"checkout":{"id":"ch_checkout"}}});
    callback(&db, "live", &refund).unwrap();
    refund["id"] = json!("evt_refund2");
    callback(&db, "live", &refund).unwrap();
    assert_eq!(balance(&db), 16_000_000_001);
    let rows = db
        .all("SELECT id FROM finance_creem_cases WHERE status='open'", [])
        .unwrap();
    assert_eq!(rows.len(), 1);
    let input = json!({"order":o["id"],"id":rows[0]["id"],"decision":"confirmed by merchant","confirmed":true});
    assert!(orders::review(&db, &account("member"), &input).is_err());
    orders::review(&db, &account("admin"), &input).unwrap();
    assert_eq!(
        orders::review(&db, &account("admin"), &input).unwrap()["repeated"],
        true
    );
    callback(&db, "live", &refund).unwrap();
    assert_eq!(
        db.scalar(
            "SELECT count(*) FROM finance_creem_cases WHERE status='open'",
            []
        )
        .unwrap(),
        0
    );
    assert_eq!(balance(&db), 16_000_000_001);
}
#[test]
fn interrupted_checkouts_recover_without_creating_a_second_payment() {
    let (db, o, e) = prepare("live");
    let key = o["id"].as_str().unwrap();
    let status = || orders::load(&db, key).unwrap()["status"].clone();
    // A lost concurrent preflight may not overwrite the successful claim.
    events::interrupted(&db, key, false).unwrap();
    assert_eq!(status(), "checkout");
    events::interrupted(&db, key, true).unwrap();
    assert_eq!(status(), "review");
    let mut pending = e["object"].clone();
    pending["status"] = json!("pending");
    pending["checkout_url"] = json!("https://checkout.creem.io/ch_checkout");
    let out = events::apply(&db, "live", key, &pending, false).unwrap();
    assert_eq!(out["url"], pending["checkout_url"]);
    assert_eq!(status(), "checkout");
    events::interrupted(&db, key, true).unwrap();
    assert_eq!(status(), "checkout");
    callback(&db, "live", &e).unwrap();
    events::interrupted(&db, key, true).unwrap();
    assert_eq!(status(), "settled");
    assert_eq!(balance(&db), 16_000_000_001);
    let (db, o, e) = prepare("live");
    let key = o["id"].as_str().unwrap();
    db.execute(
        "UPDATE finance_creem_orders SET requested=NULL,state='new'",
        [],
    )
    .unwrap();
    events::interrupted(&db, key, false).unwrap();
    assert_eq!(orders::load(&db, key).unwrap()["status"], "declined");
    assert!(callback(&db, "live", &e).is_err());
    assert_eq!(balance(&db), 0);
}

#[test]
fn out_of_order_dispute_blocks_credit() {
    let (db, _, e) = prepare("live");
    let dispute = json!({"eventType":"dispute.created","id":"evt_chargeback","object":{"id":"disp_1","mode":"prod","amount":1450,"currency":"USD","checkout":{"id":"ch_checkout"}}});
    let mut unrelated = dispute.clone();
    unrelated["object"]["checkout"]["request_id"] = json!("other_service");
    callback(&db, "live", &unrelated).unwrap();
    assert_eq!(
        db.scalar("SELECT count(*) FROM finance_creem_early", [])
            .unwrap(),
        0
    );
    callback(&db, "live", &dispute).unwrap();
    callback(&db, "live", &e).unwrap();
    assert_eq!(balance(&db), 0);
    assert_eq!(
        db.scalar(
            "SELECT count(*) FROM finance_creem_cases WHERE status='open'",
            []
        )
        .unwrap(),
        1
    );
    assert_eq!(
        db.scalar("SELECT count(*) FROM finance_creem_early", [])
            .unwrap(),
        0
    );
}
