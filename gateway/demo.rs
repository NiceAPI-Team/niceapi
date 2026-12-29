//! Explicit, loopback-only demonstration. SQLite and upstream fixtures live
//! only for this process. No configured production origins are inherited.
use crate::{
    access::{self, Identity},
    auth::Session,
    catalog, commerce,
    crypto::{id, sha},
    db::{Store, now},
    error::{Error, Result},
    ledger::{self, Admit, Outcome},
    money::Usage,
    network::Network,
    plans, rewards,
};
use axum::{
    Json, Router,
    extract::Path,
    response::{IntoResponse, Response, Sse, sse::Event},
    routing::{get, post},
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{convert::Infallible, net::Ipv4Addr, time::Duration};
use tokio::time::sleep;

const MODELS: [(&str, &str, &str); 6] = [
    ("gpt-4.1", "2", "8"),
    ("claude-sonnet-4", "3", "15"),
    ("gemini-2.5-flash", "0.3", "2.5"),
    ("deepseek-chat", "0.28", "0.42"),
    ("qwen-plus", "0.4", "1.2"),
    ("kimi-k2", "0.6", "2.5"),
];
const SAMPLES: [(&str, &str); 3] = [
    ("sample/embedding", "embedding"),
    ("sample/rerank", "rerank"),
    ("sample/transcription", "transcription"),
];
const ACTOR: &str = "许知遥";
fn seed(db: &Store, url: &str, net: &Network) -> Result<()> {
    let t = now();
    let session = Session {
        id: id("u"),
        name: ACTOR.into(),
        role: "admin".into(),
        project: None,
        hash: String::new(),
        csrf: String::new(),
        expires: 0,
        created: t,
    };
    let mut channels = vec![];
    for (name, region) in [
        ("星河 · 华东", "east"),
        ("云帆 · 华南", "south"),
        ("北极光 · 亚太", "north"),
    ] {
        let c = catalog::save_channel(
            db,
            net,
            ACTOR,
            None,
            &json!({"name":name,"provider":"openai","url":format!("{url}/{region}/v1"),"noKey":true,"limits":{"rpm":600,"tpm":2000000}}),
        )?;
        channels.push(c["id"].as_str().ok_or_else(Error::internal)?.to_owned())
    }
    let names = MODELS.map(|(name, _, _)| name);
    let mut models = vec![];
    for (idx, (name, input, output)) in MODELS.iter().enumerate() {
        let price = json!({"mode":"tokens","input":input,"output":output,"read":"0.1"});
        let lanes=channels.iter().enumerate().map(|(i,ch)|json!({"channel":ch,"upstream":name,"cost":{"mode":"tokens","input":(["0.17","0.2","0.12"][i]),"output":(["0.3","0.36","0.21"][i])},"weight":([65,25,10][i])})).collect::<Vec<_>>();
        models.push(json!({"name":name,"lanes":lanes,"maxOutput":8192,"rate":price,"policy":(["adaptive","latency","throughput"][idx%3]),"tuning":{"allowPreference":true,"maxLatency":1200,"minSpeed":18,"maxError":10,"minSamples":3,"window":900,"explore":4,"firstContentMs":1500}}));
    }
    for (name, kind) in SAMPLES {
        let rate = if kind == "embedding" {
            json!({"mode":"tokens","input":"0.1","output":"0"})
        } else {
            json!({"mode":"request","each":"0.001"})
        };
        models.push(json!({"name":name,"kind":kind,"maxOutput":512,
           "rate":rate,"lanes":[{"channel":channels[0],"upstream":name,"weight":100}]
        }));
    }
    catalog::batch(
        db,
        ACTOR,
        &json!({"models":models,"reason":"演示环境初始目录"}),
        false,
    )?;
    for (i, (desc, tags)) in [
        ("日常问答、提取信息与结构化写作", ["通用", "信息提取"]),
        ("理解长文，协助编写和审阅代码", ["编程", "长文"]),
        ("轻量对话与批量文档整理", ["轻量", "文档"]),
        ("中文问答、润色和要点提炼", ["中文", "写作"]),
        ("分类、摘要与多语言文本处理", ["多语言", "分类"]),
        ("长篇创作与资料分析", ["长文", "分析"]),
    ]
    .iter()
    .enumerate()
    {
        crate::market::publish(
            db,
            ACTOR,
            &json!({"name":names[i],"description":desc,"tags":tags,"featured":i==3}),
        )?;
    }
    db.set("statusPage",&json!({"version":1,"enabled":true,"title":"NiceAPI","intro":"本机演示 · 服务表现由模拟调用生成。","support":"","timing":true,"services":[{"model":names[0],"label":"通用对话"},{"model":names[1],"label":"长文创作"},{"model":names[2],"label":"多模态理解"},{"model":names[3],"label":"推理服务"}],"notices":[],"updated":now()}))?;
    db.set("landingPage",&json!({"published":true,"models":names,"version":1,"name":"NiceAPI","intro":"让每一次调用，都更好","notice":""}))?;
    let mut projects = vec![];
    for (i, (name, budget)) in [("个人空间", "80"), ("北辰设计", "350"), ("产品研发", "600")]
        .into_iter()
        .enumerate()
    {
        let p = access::save_project(
            db,
            ACTOR,
            (i == 0).then_some("default"),
            &json!({"name":name,"prepaid":true,"protection":{"batches":true},"budget":budget,"version":if i==0{1}else{0}}),
        )?;
        let pid = p["id"].as_str().ok_or_else(Error::internal)?;
        commerce::post(
            db,
            ACTOR,
            pid,
            "credit",
            [48, 188, 365][i] * 1_000_000_000,
            &id("load"),
            "初始演示余额",
        )?;
        db.execute(
            "UPDATE movements SET at=? WHERE project=?",
            params![t - 14 * 86_400_000, pid],
        )?;
        commerce::save_policy(
            db,
            &session,
            &json!({"project":pid,"billing":"auto","plans":true,"requests":true}),
            None,
        )?;
        projects.push(pid.to_owned());
        let mut keys = vec![];
        for name in ["开发环境", "工作台试用", "数据分析"] {
            let key = access::save_key(
                db,
                &session,
                None,
                None,
                &json!({"name":name,"project":pid,"budget":"32","period":"month","rpm":120,"parallel":8}),
            )?;
            let raw = key["token"].as_str().ok_or_else(Error::internal)?;
            keys.push(access::authorize(
                db,
                &Identity::Key(sha(raw)),
                Ipv4Addr::LOCALHOST.into(),
            )?)
        }
        for n in (0..273i64).rev() {
            let idx = (n * 7 + n / 7 + i as i64) as usize % names.len();
            let m = catalog::get(db, names[idx])?;
            let key = &keys[(n as usize / 2) % 3];
            let ci = (n as usize / 6 + i + idx) % 3;
            let u = Usage {
                input: 420 + (n * 491) % 8200,
                read: 180 + n * 10,
                output: 180 + (n * 101) % 2600,
                ..Default::default()
            };
            let days = [38, 22, 26, 24, 31, 21, 17, 28, 23, 21, 22];
            let mut offset = n;
            let mut day = 0;
            while day < days.len() - 1 && offset >= days[day] {
                offset -= days[day];
                day += 1
            }
            let ts = t
                - 68_000
                - day as i64 * 86400000
                - if day == 0 {
                    offset * 31_000
                } else {
                    offset * 540_000
                };
            let ticket = ledger::admit_at(
                db,
                key,
                &m,
                Admit {
                    endpoint: "chat",
                    stream: true,
                    input: u.total_in() + 450,
                    output: u.output + 1000,
                    idem: None,
                },
                ts,
            )?;
            let failed = (n + i as i64 * 17) % 93 == 43;
            // Give the synthetic models different startup and decode profiles.
            // Short and long answers should not always favor the same route.
            let first = [178, 326, 548][ci] + (n * 29) % 130 + [90, 0, 200, 325, 65, 125][idx];
            let rate = [49, 93, 63][ci] + (n * 13) % 12 + [0, -12, 15, 32, -6, 6][idx];
            let elapsed = first + (u.output - 1) * 1000 / rate;
            let out = Outcome {
                status: if failed { "failed" } else { "ok" },
                code: if failed { 502 } else { 200 },
                error: failed.then_some("upstream_unavailable"),
                delivered: !failed,
                provider: Some("openai".into()),
                channel: Some(channels[ci].clone()),
                upstream: Some(names[idx].into()),
                usage: (!failed).then_some(u),
                wholesale: Some(m["lanes"][ci]["cost"].clone()),
                ttft: (!failed).then_some(first),
                trail: vec![
                    json!({"channel":channels[ci],"reason":"优先综合表现","elapsed":elapsed,"ttft":first,"tps":(u.output-1)*1000/(elapsed-first),"status":if failed{"failed"}else{"ok"},"version":1}),
                ],
                ..Default::default()
            };
            ledger::complete_at(db, &ticket, &out, ts + elapsed)?;
            db.execute(
                "UPDATE movements SET at=? WHERE ref=?",
                params![ts + elapsed, ticket.id],
            )?;
        }
    }
    for (name, role, project) in [
        (ACTOR, "admin", None),
        ("林夏", "member", Some(&projects[0])),
        ("北辰设计", "member", Some(&projects[1])),
        ("只读体验", "viewer", Some(&projects[1])),
    ] {
        let uid = if name == ACTOR {
            session.id.clone()
        } else {
            id("u")
        };
        db.execute(
            "INSERT INTO users VALUES(?,?,?, ?,?,1,?)",
            params![uid, name, "disabled", role, project, t - 1490000000],
        )?;
    }
    rewards::configure(
        db,
        &session,
        &json!({"daily":"0.05","cap":"200","bonus":"0.8","gift":"0.3","monthly":"20","referrals":true,"confirmed":true,"models":names}),
    )?;
    for (name, quota, price) in [("探索月包", "12", "9"), ("创作月包", "36", "25")] {
        plans::save(
            db,
            ACTOR,
            None,
            &json!({"name":name,"quota":quota,"price":price,"overage":"wallet"}),
        )?;
    }
    Ok(())
}
async fn chat(Path(region): Path<String>, Json(b): Json<V>) -> Response {
    let model = b["model"].as_str().unwrap_or("niceapi");
    let rid = id("chatcmpl");
    let created = now() / 1000;
    let (latency, speed) = match region.as_str() {
        "east" => (165, 28),
        "south" => (300, 17),
        _ => (475, 36),
    };
    let prompt = b["messages"]
        .as_array()
        .and_then(|l| l.last())
        .and_then(|m| m["content"].as_str())
        .unwrap_or("");
    let answer = if prompt.contains("计费") || prompt.contains("价格") {
        "发送前，NiceAPI 会按当前价目表和输出上限预留额度。响应结束后，只按上游报告的实际用量结算。打开这笔调用的明细，就能核对缓存命中、单价和实付金额。"
    } else if prompt.contains("路由") || prompt.contains("延迟") || prompt.contains("线路") {
        "我会先筛掉不可用、超出预算或不支持请求的线路，再结合首字延迟、生成速度和近期成功率排序。你可以改成低延迟或高速优先，在调用记录中查看选择原因。"
    } else {
        "你好，欢迎来到 NiceAPI！这是一次本机演示。你的请求已通过 Rust 网关完成密钥校验、额度预留和线路选择。试试问我「如何选择线路」或「一次调用如何计费」。"
    };
    let text = answer
        .chars()
        .take(
            b["max_tokens"]
                .as_u64()
                .or_else(|| b["max_completion_tokens"].as_u64())
                .unwrap_or(256) as usize,
        )
        .collect::<String>();
    let input = (b["messages"].to_string().len() / 3 + 8) as i64;
    let output = text.chars().count() as i64;
    let usage =
        json!({"prompt_tokens":input,"completion_tokens":output,"total_tokens":input+output});
    sleep(Duration::from_millis(latency)).await;
    if b["stream"] != true {
        return Json(json!({"model":model,"id":rid,"created":created,"object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":text},"finish_reason":"stop"}],"usage":usage})).into_response();
    }
    let mut frames = Vec::new();
    let chunk = |delta: V, stop: V| {
        json!({"model":model,"id":rid,"created":created,"object":"chat.completion.chunk","choices":[{"index":0,"delta":delta,"finish_reason":stop}]}).to_string()
    };
    frames.push(chunk(json!({"role":"assistant","content":""}), V::Null));
    for slice in text.chars().collect::<Vec<_>>().chunks(3) {
        frames.push(chunk(
            json!({"content":slice.iter().collect::<String>()}),
            V::Null,
        ))
    }
    frames.push(chunk(json!({}), json!("stop")));
    frames.push(json!({"model":model,"id":rid,"created":created,"object":"chat.completion.chunk","choices":[],"usage":usage}).to_string());
    frames.push("[DONE]".to_owned());
    Sse::new(futures_util::stream::unfold(
        frames.into_iter(),
        move |mut it| async move {
            let line = it.next()?;
            sleep(Duration::from_millis(speed)).await;
            Some((Ok::<_, Infallible>(Event::default().data(line)), it))
        },
    ))
    .into_response()
}
// Local fixtures never send the uploaded files or user text to any other service.
async fn embedding(Json(v): Json<V>) -> Json<V> {
    let count = v["input"]
        .as_array()
        .filter(|a| !a.first().is_some_and(V::is_number))
        .map_or(1, Vec::len);
    let data: Vec<V> = (0..count.min(2048))
        .map(|i| json!({"index":i,"object":"embedding","embedding":[0.08,0.16,0.32,0.64]}))
        .collect();
    Json(
        json!({"object":"list","model":"sample/embedding","usage":{"prompt_tokens":4*count,"total_tokens":4*count},"data":data}),
    )
}
async fn rerank(Json(v): Json<V>) -> Json<V> {
    let n = v["documents"].as_array().map_or(0, Vec::len);
    let results: Vec<V> = (0..n.min(2048))
        .map(|i| json!({"index":i,"relevance_score":0.92/(1+i) as f64}))
        .collect();
    Json(json!({"model":"sample/rerank","results":results}))
}
pub async fn serve(db: &Store) -> anyhow::Result<String> {
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let url = format!("http://{}", listener.local_addr()?);
    let net = Network::new(&url, true)?;
    db.tx(|db| seed(db, &url, &net))?;
    let router = Router::new()
        .route("/{region}/v1/chat/completions", post(chat))
        .route("/{region}/v1/embeddings", post(embedding))
        .route("/{region}/v1/rerank", post(rerank))
        .route(
            "/{region}/v1/audio/transcriptions",
            post(|_body: axum::body::Bytes| async {
                Json(json!({"text":"演示转写结果。已接收音频，未执行真实识别。"}))
            }),
        )
        .route(
            "/{region}/v1/models",
            get(|| async {
                let data: Vec<V> = MODELS
                    .iter()
                    .map(|v| v.0)
                    .chain(SAMPLES.iter().map(|v| v.0))
                    .map(|name| json!({"id":name,"object":"model"}))
                    .collect();
                Json(json!({"object":"list","data":data}))
            }),
        )
        .layer(axum::extract::DefaultBodyLimit::max(8 * 1024 * 1024));
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    Ok(url)
}
