//! Offline only. Build provider requests without sending, and inject fixture
//! responses through the same decoder, authorization and ledger as HTTP calls.
use super::*;
use crate::{
    access::{self, Identity},
    admission::{Admission, Headers, Prepared},
    auth::Session,
    catalog,
    crypto::sha,
    db::now,
    ledger::{self, Outcome},
    routing::Routes,
};
use axum::http::{HeaderMap, Response};
use std::net::Ipv4Addr;

#[test]
fn public_pages_require_unambiguous_https_and_public_dns() {
    assert!(page("https://docs.example.org/guide?lang=zh").is_ok());
    for url in [
        "http://example.org/",
        "file:///index.html",
        "https://localhost/",
        "https://app.localhost/",
        "https://127.0.0.1/",
        "https://0x7f000001/",
        "https://[::1]/",
        "https://169.254.169.254/",
        "https://metadata.google.internal/",
        "https://proxy.local/",
        "https://site.localdomain/",
        "https://u:p@site.example.org/",
        "https://site.example.org:/",
        "https://site.example.org:8000/",
        "https://site.example.org/#fragment",
        "https://site.example.org/?X-Amz-Signature=private",
        "https://site.example.org/?access%5Ftoken=private",
        "https://site.example.org/?url=https%3A%2F%2Fhost",
        "https://example.org\\@localhost/",
        "https://example.org./",
        "https://example.org/\r\n",
    ] {
        let e = page(url).unwrap_err();
        assert_eq!(e.code, "public_page_required");
        assert!(!e.message.contains("private"));
        assert!(body(FETCH, &json!({"url":url})).is_err());
        assert!(
            body(
                SEARCH,
                &json!({"type":"image_to_image","image":{"url":url}})
            )
            .is_err()
        );
    }
    let public = "1.1.1.1:443".parse().unwrap();
    let private = "10.1.2.3:443".parse().unwrap();
    assert!(!public_answers(std::iter::empty()));
    assert!(public_answers([public].into_iter()));
    assert!(!public_answers([public, private].into_iter()));
    assert!(!public_answers([private, public].into_iter()));
}

#[test]
fn fixed_payload_and_image_limits() {
    assert_eq!(
        body(
            SEARCH,
            &json!({"query":"a","model":"deepseek-search","stream":false})
        )
        .unwrap(),
        json!({"type":"text","query":"a","need_content":false,"count":10})
    );
    for change in [
        json!({"model":"another"}),
        json!({"query":"  "}),
        json!({"type":"other"}),
        json!({"count":51}),
        json!({"stream":true}),
        json!({"ori_question":23}),
        json!({"localization":"192.0.2.1"}),
        json!({"authorization":"none"}),
        json!({"headers":{}}),
        json!({"url":"https://example.org"}),
        json!({"image":{"url":"https://example.org"}}),
        json!({"query":"字".repeat(10001)}),
    ] {
        let mut b = json!({"query":"a"});
        b.as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        assert!(body(SEARCH, &b).is_err());
    }
    let raw = STANDARD.encode(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR");
    let b = body(
        SEARCH,
        &json!({"type":"image_to_image","image":{"base64":raw,"region":{"x_min":0.25}}}),
    )
    .unwrap();
    assert_eq!(b["image"]["region"]["x_max"], 1.0);
    assert_eq!(b["image"]["base64"], raw);
    assert!(b.get("query").is_none());
    let url = "https://images.example.org/sample.jpg";
    for bad in [
        json!({"base64":raw,"url":url}),
        json!({"base64":"data:image/png;base64,ABC"}),
        json!({"base64":STANDARD.encode(b"plain text vs images")}),
        json!({"base64": "A".repeat(IMAGE_LIMIT.div_ceil(3)*4+1)}),
        json!({"url":url,"region":{"x_min":0.5,"x_max":0.5}}),
        json!({"url":url,"region":{"y_max":1.5}}),
        json!({"url":url,"secret":"ignored"}),
        json!({"url":url,"region":{"rotation":3}}),
    ] {
        assert!(image(&bad).is_err())
    }
    let body = json!({"type":"text_to_image","results":[{
        "title":"photo","url":"https://example.org/page","image":{"url":url,"secret":"ignored"},
        "content":[{"type":"image","img_url":url},{"type":"text","text":"caption"}]
    }]});
    let (reply, usage) = parsed(SEARCH, &body, &json!({"type":"text_to_image"})).unwrap();
    assert_eq!(reply["results"][0]["image"]["url"], url);
    assert_eq!(reply["results"][0]["content"][1]["text"], "caption");
    assert!(!reply.to_string().contains("ignored"));
    assert_eq!(usage.detail.web_search, 1);
    assert!(parsed(SEARCH, &body, &json!({"type":"text"})).is_err());
    assert!(parsed(SEARCH, &json!({"results":[{}]}), &V::Null).is_err());
    assert!(parsed(FETCH, &json!({"title":"no content"}), &V::Null).is_err());
    assert!(parsed(FETCH, &json!({"content":"page","error":"bad"}), &V::Null).is_err());
}

#[tokio::test]
async fn native_credentials_nonempty_outcomes_and_replay_are_exact() {
    let db = Store::demo("UTC").unwrap();
    let net = Network::new("http://127.0.0.1:8099", false).unwrap();
    let ch=catalog::save_channel(&db,&net,"test",None,
        &json!({"name":"Search","provider":"openai","url":"https://api.deepseek.com","apiKey":"upstream-fixture"})).unwrap();
    let models=[SEARCH,FETCH].map(|kind| {
        let name=model(kind).unwrap();
        json!({"name":name,"kind":kind,"rate":{"mode":"request","each":"0.001"},
            "lanes":[{"channel":ch["id"],"upstream":name,"cost":{"mode":"request","each":"0.00075"}}]})
    });
    catalog::batch(&db, "test", &json!({"models":models}), false).unwrap();
    let routes = Routes::restore(&db).unwrap();
    let session = Session {
        id: "fixture".into(),
        name: "test".into(),
        role: "admin".into(),
        project: None,
        hash: String::new(),
        csrf: String::new(),
        expires: 0,
        created: now(),
    };
    let created = access::save_key(
        &db,
        &session,
        None,
        None,
        &json!({"name":"local","project":"default"}),
    )
    .unwrap();
    let token = created["token"].as_str().unwrap();
    let mut headers = HeaderMap::new();
    headers.insert("x-private", "not-forwarded".parse().unwrap());
    headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
    let held = || {
        db.one(
            "SELECT coalesce(sum(hold),0) amount FROM usage_daily WHERE key=?",
            [created["id"].as_str().unwrap()],
        )
        .unwrap()["amount"]
            .as_i64()
            .unwrap()
    };
    assert_eq!(held(), 0);
    // No request is sent in tests. Exercise the actual hold and settlement
    // paths with terminal upstream errors, including Fetch's content 404.
    for status in [401, 403, 404, 504] {
        let request = Input::parse(
            "/v1/tools/fetch",
            &headers,
            json!({"url":"https://example.org/"}).to_string().into(),
        )
        .await
        .unwrap();
        let admission = Admission {
            who: Identity::Key(sha(token)),
            remote: Ipv4Addr::LOCALHOST.into(),
            headers: Headers::read(&headers).unwrap(),
            request,
            estimate: false,
        };
        let Prepared::Forward(plan) = db.tx(|db| admission.prepare(db, &routes)).unwrap() else {
            panic!()
        };
        assert_eq!(held(), 1_000_000);
        let rejected = if status == 404 {
            Outcome::failed(404, "page_unavailable")
        } else {
            let error = adapter::status(status);
            Outcome::failed(error.status.as_u16(), error.code)
        };
        let bill = db
            .tx(|db| ledger::complete(db, &plan.ticket, &rejected))
            .unwrap();
        assert_eq!(bill["status"], "failed");
        assert_eq!(bill["charged"], 0);
        assert_eq!(bill["held"], 0);
        assert_eq!(held(), 0);
    }
    let results = json!({"type":"text","results":[
        {"url":"https://example.org/","title":"first","unknown":"private"},
        {"url":"https://example.org/2","title":"second"}
    ],"usage":{"input_tokens":900},"model":"unknown"});
    for (ep, raw, reply, empty) in [
        (SEARCH, json!({"query":"rust","count":5}), results, false),
        (
            SEARCH,
            json!({"query":"unmatched"}),
            json!({"results":[]}),
            true,
        ),
        (
            FETCH,
            json!({"url":"https://example.org/"}),
            json!({"title":"Test","content":"# Page"}),
            false,
        ),
        (
            FETCH,
            json!({"url":"https://example.org/"}),
            json!({"title":"","content":""}),
            true,
        ),
    ] {
        let path = if ep == SEARCH {
            "/v1/tools/search"
        } else {
            "/v1/tools/fetch"
        };
        let request = Input::parse(path, &headers, raw.to_string().into())
            .await
            .unwrap();
        assert_eq!(request.alias, model(ep).unwrap());
        let admission = Admission {
            who: Identity::Key(sha(token)),
            remote: Ipv4Addr::LOCALHOST.into(),
            headers: Headers::read(&headers).unwrap(),
            request,
            estimate: false,
        };
        let Prepared::Forward(plan) = db.tx(|db| admission.prepare(db, &routes)).unwrap() else {
            panic!()
        };
        let lane = &plan.lanes[0];
        assert_eq!(plan.ticket.reserved, 1_000_000);
        assert_eq!(held(), plan.ticket.reserved);
        let req = adapter::build(&net, &plan.request, lane)
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            req.url().as_str(),
            format!("https://api.deepseek.com{path}")
        );
        assert_eq!(req.headers()["authorization"], "Bearer upstream-fixture");
        assert!(req.headers()["authorization"].is_sensitive());
        assert!(!req.headers().contains_key("x-private"));
        let wire: V = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
        assert!(wire.get("model").is_none());
        assert!(wire.get("stream").is_none());
        assert!(!wire.to_string().contains(token));
        if ep == FETCH {
            assert_eq!(wire, raw)
        }
        let response = reqwest::Response::from(
            Response::builder()
                .status(200)
                .body(reply.to_string())
                .unwrap(),
        );
        let decoded = adapter::decode(response, lane, &plan.request, "fixture")
            .await
            .unwrap();
        let public = axum::body::to_bytes(decoded.response.into_body(), 64000)
            .await
            .unwrap();
        let clean = std::str::from_utf8(&public).unwrap();
        assert!(!clean.contains("private") && !clean.contains("unknown"));
        let usage = decoded.usage.unwrap();
        assert!(usage.valid());
        assert_eq!(usage.total_in() + usage.output, 0);
        assert_eq!(usage.detail.web_search, i64::from(ep == SEARCH && !empty));
        assert_eq!(usage.detail.web_fetch, i64::from(ep == FETCH && !empty));
        let out = Outcome {
            code: 200,
            status: "ok",
            delivered: true,
            usage: Some(usage),
            empty_tool: usage.detail.web_fetch == 0 && usage.detail.web_search == 0,
            wholesale: lane.cost.clone(),
            channel: Some(lane.id.clone()),
            provider: Some("openai".into()),
            ..Default::default()
        };
        let bill = db
            .tx(|db| ledger::complete(db, &plan.ticket, &out))
            .unwrap();
        assert_eq!(bill["charged"], if empty { 0 } else { 1_000_000 });
        assert_eq!(bill["held"], 0);
        assert_eq!(held(), 0);
        let saved = db
            .one(
                "SELECT cost,receipt AS 'receipt:json' FROM requests WHERE id=?",
                [&plan.ticket.id],
            )
            .unwrap();
        assert_eq!(saved["cost"], if empty { 0 } else { 750_000 });
        assert_eq!(saved["receipt"]["emptyResult"] == true, empty);

        // Even a trusted private origin, another public host or a different
        // model must not be able to receive a credential after lane edits.
        let mut changed = crate::routing::lanes(&db, &plan.model, Some(&plan.key), "", 1)
            .unwrap()
            .remove(0);
        for base in [
            "http://127.0.0.1:8099/v1",
            "https://api.deepseek.com/v1/extra",
            "https://api.deepseek.com.example.org/v1",
        ] {
            changed.base = base.into();
            assert!(adapter::build(&net, &plan.request, &changed).is_err());
        }
        changed.base = "https://api.deepseek.com/v1".into();
        changed.remote = "other".into();
        assert!(adapter::build(&net, &plan.request, &changed).is_err());
    }
    for name in ["deepseek-search", "deepseek-fetch"] {
        let delta =
            catalog::replay(&db, name, &json!({"mode":"request","each":"0.002"}), 10).unwrap();
        assert_eq!(delta["before"], "0.001");
        assert_eq!(delta["after"], "0.002");
    }
}
