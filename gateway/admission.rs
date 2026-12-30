//! Authenticate, apply the project policy and lock the price and the maximum debit
//! together. No upstream I/O is allowed inside a store transaction.
use crate::{
    access::{self, Access, Identity},
    auth, catalog,
    crypto::sha,
    db::{Store, boundary, now},
    error::{Error, Result, text},
    ledger::{self, Admit, Ticket},
    money::{self, Usage, usd},
    network::header,
    protect, reports,
    request::Input,
    routing::{self, Lane, RouteQuery, Routes},
    server::{Query, json_body},
};
use axum::http::HeaderMap;
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    sync::Arc,
};

pub fn identity(h: &HeaderMap, path: &str, bytes: &[u8]) -> Result<Identity> {
    if matches!(path, "/api/play" | "/api/play/estimate") {
        let obj = json_body(bytes)?;
        return Ok(Identity::Browser {
            hash: auth::cookie(h),
            csrf: header(h, "x-csrf-token").unwrap_or_default().into(),
            project: text(&obj, "project", 96)?.into(),
            key: obj["key"].as_str().map(str::to_owned),
        });
    }
    let bearer = header(h, "authorization")
        .and_then(|s| s.split_once(' '))
        .filter(|v| v.0.eq_ignore_ascii_case("bearer"))
        .map(|v| v.1);
    let raw = bearer
        .or_else(|| {
            if path.starts_with("/mj/") || path.starts_with("/v1/mj/") {
                header(h, "mj-api-secret")
            } else {
                None
            }
        })
        .or_else(|| header(h, "x-api-key"))
        .or_else(|| header(h, "x-goog-api-key"))
        .map(str::trim)
        .filter(|s| s.starts_with("nk_") && s.len() <= 256)
        .ok_or_else(|| Error::new(401, "invalid_api_key", "请提供有效的 NiceAPI 访问密钥"))?;
    Ok(Identity::Key(sha(raw)))
}
fn usage(db: &Store, k: &Access) -> Result<V> {
    let period = k.record["period"].as_str().unwrap_or("month");
    let t = now();
    let since = boundary(t, db.zone, period);
    let display = |from: i64, max: Option<i64>, model: Option<&str>| -> Result<V> {
        let (spent,held):(i64,i64)=db.query_row("SELECT coalesce(sum(charged),0),coalesce(sum(hold),0) FROM usage_daily WHERE key=?1 AND accountDay>=?2 AND (?3 IS NULL OR model=?3)",params![k.id,from,model],|r|Ok((r.get(0)?,r.get(1)?)))?;
        Ok(
            json!({"limit":max.map(usd),"spent":usd(spent),"held":usd(held),"remaining":max.map(|n|usd((n-spent-held).max(0)))}),
        )
    };
    let mut result = display(since, k.record["budget"].as_i64(), None)?;
    let f = ledger::forecast(db, k, "", t)?;
    let windows = f
        .limits
        .iter()
        .filter(|v| matches!(v["scope"].as_str(), Some("key" | "project_key")))
        .collect::<Vec<_>>();
    let sub = &f.funds.sub;
    let subscription = if sub["active"] == true {
        let windows = f
            .limits
            .iter()
            .filter(|v| v["scope"] == "subscription")
            .collect::<Vec<_>>();
        let usd_field = |v: &V| usd(v.as_i64().unwrap_or_default());
        json!({"active":true,"expires":sub["ends"],"cycle_start":sub["start"],"cycle_end":sub["end"],"quota":usd_field(&sub["terms"]["quota"]),"available":usd_field(&sub["available"]),"windows":windows,"charged":usd_field(&sub["charged"]),"held":usd_field(&sub["held"]),"billing":f.funds.billing,"wallet_overage":f.funds.wallet})
    } else if sub["paused"] == true {
        json!({"active":false,"paused":true})
    } else {
        V::Null
    };
    let mut models = json!({});
    if let Some(caps) = k.record["modelCaps"].as_object() {
        for (name, cap) in caps {
            models[name] = display(since, cap.as_i64(), Some(name))?
        }
    }
    result["capacity"] = crate::capacity::summary(db, k, t)?;
    let more = json!({"id":k.id,"name":k.record["name"],"prefix":k.record["prefix"],"period":period,"since":since,"currency":"USD","zone":db.zone.name(),"rotated":k.grace.is_some(),"expires":k.grace.or_else(||k.record["expires"].as_i64()),"windows":windows,"subscription":subscription,"models":models});
    if let (V::Object(r), V::Object(extra)) = (&mut result, more) {
        r.extend(extra)
    }
    Ok(result)
}
fn models(db: &Store, k: &Access, path: &str) -> Result<V> {
    let gemini = path.starts_with("/v1beta") && !path.contains("/openai/");
    let mut eligible = HashMap::new();
    let providers = db.all(
        "SELECT id,provider FROM channels WHERE enabled AND NOT archived AND length(secret)>0",
        [],
    )?;
    for c in &providers {
        if let Some(id) = c["id"].as_str()
            && k.channel(id)
            && (!gemini || c["provider"] == "gemini")
        {
            eligible.insert(
                id.to_owned(),
                c["provider"].as_str().unwrap_or_default().to_owned(),
            );
        }
    }
    let agreement = crate::agreements::read(db, &k.project)?;
    let mut rows = Vec::new();
    let single = path
        .split_once("/models/")
        .map(|(_, v)| catalog::path_model(v))
        .transpose()?;
    for m in catalog::models(db)? {
        let name = m["name"].as_str().ok_or_else(Error::internal)?;
        if m["enabled"] != true || !k.allows(name) || single.as_deref().is_some_and(|s| s != name) {
            continue;
        }
        let mut meta = catalog::public_model(&m, &eligible, &V::Null);
        if meta["available"] != true {
            continue;
        }
        crate::market::attach(db, &mut meta)?;
        let val = if gemini {
            let mut methods = match m["kind"].as_str() {
                Some("chat") => vec!["generateContent", "streamGenerateContent"],
                Some("embedding") => vec!["embedContent", "batchEmbedContents"],
                _ => continue,
            };
            if m["tuning"]["allowCount"] == true && m["kind"] == "chat" {
                methods.push("countTokens")
            }
            json!({"name":format!("models/{name}"),"displayName":name,"outputTokenLimit":meta["maxOutput"],"inputTokenLimit":meta["contextLimit"],"supportedGenerationMethods":methods})
        } else {
            let mut price = m["rate"].clone();
            let terms = crate::agreements::select(&agreement, name, now());
            crate::agreements::apply(&mut price, terms.clone());
            price["currency"] = json!("USD");
            if price["mode"] != "variants" && price["mode"] != "metered" {
                price["unit"] = json!(if price["mode"] == "tokens" {
                    "1M tokens"
                } else {
                    "request"
                });
            }
            price["version"] = m["priceId"].clone();
            if price["schedule"].is_object() {
                let mut current = crate::bands::at(&m["rate"], now())?;
                crate::agreements::apply(&mut current, terms);
                price["current_window"] = current["priceWindow"].clone();
                price["effective"] = current;
            }
            json!({"id":name,"object":"model","owned_by":"niceapi","created":m["created"].as_i64().unwrap_or(0)/1000,"type":"model","display_name":name,"kind":m["kind"],"price_version":m["priceId"],"pricing":price,"max_output_tokens":meta["maxOutput"],"max_output":meta["maxOutput"],"context_window":meta["contextLimit"],"card":meta["card"],"endpoints":meta["endpoints"],"blocked_capabilities":meta["blocked"],"routing_preferences":meta["routingPreferences"],"native_count":m["tuning"]["allowCount"]==true,"continuation_hours":m["tuning"]["continuationHours"].as_i64().unwrap_or_default(),"dimensions":m["tuning"]["vectorSize"]})
        };
        if single.is_some() {
            return Ok(val);
        }
        rows.push(val)
    }
    if single.is_some() {
        return Err(Error::new(404, "model_not_found", "模型不可用"));
    }
    Ok(if gemini {
        json!({"models":rows})
    } else {
        json!({"object":"list","data":rows,"has_more":false,"first_id":rows.first().map(|v|&v["id"]),"last_id":rows.last().map(|v|&v["id"])})
    })
}
pub fn lookup(db: &Store, k: &Access, path: &str, q: &Query, idem: Option<&str>) -> Result<V> {
    if let Some(handle) = crate::jobs::vendors::fetch(path) {
        return crate::jobs::vendors::mj_result(db, k, handle);
    }
    if let Some(suffix) = crate::video::suffix(path) {
        return crate::video::list(db, k, suffix, q);
    }
    match path {
        "/v1/usage" => usage(db, k),
        "/v1/refunds" => reports::refunds(db, k, q),
        "/v1/requests" => reports::receipts(db, k, path, q, idem),
        _ if path.starts_with("/v1/requests/") => reports::receipts(db, k, path, q, idem),
        _ if [
            "/v1/models",
            "/v1beta/models",
            "/v1beta1/models",
            "/v1beta/openai/models",
        ]
        .iter()
        .any(|p| path == *p || path.strip_prefix(p).is_some_and(|s| s.starts_with('/'))) =>
        {
            models(db, k, path)
        }
        _ => Err(Error::missing()),
    }
}
#[derive(Clone)]
pub struct Headers {
    pub idem: Option<String>,
    pub max: Option<i64>,
    pub version: Option<i64>,
    pub agreement: Option<i64>,
    pub frozen_agreement: Option<V>,
    pub window: Option<String>,
    pub preference: Option<String>,
    pub seed: Option<String>,
}
impl Headers {
    pub fn read(h: &HeaderMap) -> Result<Self> {
        let required = |k: &str| -> Result<Option<&str>> {
            if h.get_all(k).iter().count() > 1 || h.contains_key(k) && header(h, k).is_none() {
                return Err(Error::invalid("请求头无效或重复"));
            }
            Ok(header(h, k))
        };
        let version = required("x-niceapi-price-version")?
            .map(|s| {
                s.parse::<i64>()
                    .ok()
                    .filter(|v| *v > 0)
                    .ok_or_else(|| Error::invalid("价表版本须为正整数"))
            })
            .transpose()?;
        let agreement = required("x-niceapi-agreement-version")?
            .map(|s| {
                s.parse::<i64>()
                    .ok()
                    .filter(|v| *v >= 0)
                    .ok_or_else(|| Error::invalid("协议价版本须为非负整数"))
            })
            .transpose()?;
        let window = required("x-niceapi-price-window")?
            .map(|v| crate::error::choice(v, &["peak", "off_peak"]).map(str::to_owned))
            .transpose()?;
        let max = required("x-niceapi-max-usd")?
            .map(|s| money::amount(&json!(s)))
            .transpose()?;
        let preference = required("x-niceapi-preference")?
            .filter(|s| *s != "default")
            .map(str::to_owned);
        let session = required("x-niceapi-session")?;
        if session.is_some_and(|v| v.len() > 160) {
            return Err(Error::invalid("会话标识最多 160 字节"));
        }
        let seed = session.filter(|v| !v.trim().is_empty()).map(sha);
        let idem = required("idempotency-key")?.map(str::to_owned);
        Ok(Self {
            idem,
            max,
            version,
            agreement,
            frozen_agreement: None,
            window,
            preference,
            seed,
        })
    }
}
pub struct Plan {
    pub batch: Option<String>,
    pub request: Input,
    pub key: Access,
    pub model: V,
    pub lanes: Vec<Lane>,
    pub policy: String,
    pub ticket: Ticket,
    exclusions: HashMap<String, String>,
    seed: String,
    session: Option<String>,
    identity: Identity,
    remote: IpAddr,
    pub first_wait: u64,
    pub redactions: V,
    pub extension_trace: V,
}
impl Plan {
    pub fn query<'a>(&'a self, tried: &'a HashSet<String>) -> RouteQuery<'a> {
        RouteQuery {
            model: &self.model,
            policy: &self.policy,
            lanes: &self.lanes,
            stream: self.request.stream,
            sample: Usage {
                input: self.request.input,
                output: self.request.output,
                ..Default::default()
            },
            tried,
            seed: &self.seed,
            continuity: self.session.as_deref().map(routing::Continuity::Scoped),
            exclusions: &self.exclusions,
            ceiling: None,
        }
    }
    pub fn recheck(&self, db: &Store, index: usize) -> Result<()> {
        let k = access::authorize(db, &self.identity, self.remote)?;
        if self.request.endpoint == "realtime" {
            crate::realtime::allow(&k)?;
        }
        if let Some(bid) = &self.batch {
            crate::batch_store::allow(&k)?;
            if !db.exists("SELECT 1 FROM batches WHERE id=? AND status='in_progress' AND running=? AND expires>?",params![bid,self.ticket.id,now()])?{return Err(Error::new(409,"batch_changed","批次已取消或已经过期"))}
        }
        let l = &self.lanes[index];
        if k.id != self.key.id
            || k.project != self.key.project
            || k.rules != self.key.rules
            || !k.allows(&self.request.alias)
            || !k.channel(&l.id)
        {
            return Err(Error::forbidden());
        }
        if !db.exists("SELECT 1 FROM channels c,models m WHERE c.id=? AND c.enabled AND c.archived=0 AND c.version=? AND m.name=? AND m.enabled AND m.archived=0 AND m.version=?",params![l.id,l.version,self.request.alias,self.model["version"].as_i64()])?{return Err(Error::conflict())}
        Ok(())
    }
}
pub enum Prepared {
    Quote(V),
    Forward(Arc<Plan>),
}
pub struct Admission {
    pub who: Identity,
    pub remote: IpAddr,
    pub headers: Headers,
    pub request: Input,
    pub estimate: bool,
}
impl Admission {
    pub fn prepare(self, db: &Store, routes: &Routes) -> Result<Prepared> {
        self.prepare_at(db, routes, now(), false)
    }
    pub fn prepare_at(
        self,
        db: &Store,
        routes: &Routes,
        price_time: i64,
        batch: bool,
    ) -> Result<Prepared> {
        let Self {
            who,
            remote,
            headers: h,
            mut request,
            estimate,
        } = self;
        let key = access::authorize(db, &who, remote)?;
        let mut model = catalog::get(db, &request.alias)?;
        if model["enabled"] != true || !key.allows(&request.alias) {
            return Err(Error::new(404, "model_not_found", "模型不可用"));
        }
        if request.endpoint == "realtime" {
            crate::realtime::allow(&key)?;
        }
        let extension_trace = crate::extensions::apply(db, &key.project, &mut request, &model)?;
        let redactions = protect::apply(
            &key.rules["protection"],
            &request.endpoint,
            &mut request.body,
        )?;
        let (spec, qty) = request.prepare(&mut model)?;
        model["rate"] = crate::tariff::select(&model["rate"], price_time, batch)?;
        if let Some(terms) = h.frozen_agreement {
            crate::agreements::apply(&mut model["rate"], terms);
        } else {
            crate::agreements::bind(
                db,
                &key.project,
                &request.alias,
                price_time,
                &mut model["rate"],
            )?;
        }
        let agreement_version = model["rate"]["agreement"]["version"]
            .as_i64()
            .unwrap_or_default();
        crate::tariff::bind_tools(&mut model["rate"], &request.body);
        let mut lanes = routing::lanes_at(db, &model, Some(&key), &spec, qty, price_time)?;
        request.bind(db, &key, &model, &mut lanes)?;
        let required = request.required();
        let (exclusions, issue) = request.exclusions(&lanes, &required);
        let count = lanes.len().saturating_sub(exclusions.len());
        let first_wait = request.first_wait(&model, count);
        let preference = h.preference.as_deref();
        if preference.is_some_and(|p| !catalog::preferences(&model).contains(&p)) {
            return Err(Error::new(
                400,
                "preference_unavailable",
                "该模型未开放所选的路由偏好",
            ));
        }
        let policy = preference
            .unwrap_or_else(|| model["policy"].as_str().unwrap_or("adaptive"))
            .to_owned();
        // Scope the short-lived hint to the effective caller, key and configuration.
        // Explicit provider continuations and requests subject to stateless rules
        // never read or update this map.
        let session = h
            .seed
            .as_ref()
            .filter(|_| {
                !batch
                    && !request.counting
                    && request.chain.previous.is_none()
                    && key.rules["protection"]["stateless"] != true
                    && extension_trace["stateless"] != true
                    && routing::affinity_enabled(&model, &policy)
            })
            .map(|value| {
                let caller = match &who {
                    Identity::Key(digest) => digest,
                    Identity::Browser { hash, .. } => hash,
                };
                sha(&json!([
                    caller,
                    key.project,
                    key.id,
                    key.record["keyRevision"],
                    key.record["projectRevision"],
                    model["name"],
                    model["version"],
                    request.endpoint,
                    request.stream,
                    extension_trace["version"],
                    value
                ])
                .to_string())
            });
        let seed = h.seed.unwrap_or_else(|| key.id.clone());
        let reserve = money::ceiling(&model["rate"], request.input, request.output)?;
        let price_ok = h.version.is_none_or(|v| model["priceId"] == v)
            && h.agreement.is_none_or(|v| v == agreement_version)
            && h.window
                .as_deref()
                .is_none_or(|w| model["rate"]["priceWindow"] == w);
        let guidance = |reason: &str| match reason {
            "输出超过线路上限" => "请降低最大输出 Token 数",
            "上下文超过线路上限" => "上下文空间不足，请缩短消息、清空历史或降低输出上限",
            "线路不支持所需能力" => "当前线路不支持请求中的工具或多模态能力",
            "渠道并发已满" | "渠道 RPM 已满" | "渠道 TPM 已满" => {
                "当前请求量已达上限，请稍后重试"
            }
            "故障冷却中" => "线路正在恢复，请稍后重试",
            "未达到服务目标" => "当前线路未达到服务目标，请稍后重试",
            "上游协议不兼容" | "请求无法完整转换" | "续接请求需要原生 Responses" => {
                "当前接口与模型能力不兼容，请检查接口和参数"
            }
            _ => "暂无可用线路，请检查项目权限或联系管理员",
        };
        let reason = exclusions
            .values()
            .next()
            .filter(|r| exclusions.values().all(|x| x == *r));
        let limit_ok = h.max.is_none_or(|n| reserve <= n);
        if estimate {
            let ts = now();
            let f = ledger::forecast(db, &key, &request.alias, ts)?;
            let issue_capacity = match crate::capacity::check(
                db,
                &key,
                ts,
                request.input.saturating_add(request.output),
            ) {
                Err(e) if e.status.as_u16() == 429 => Some(e),
                Err(e) => return Err(e),
                _ => None,
            };
            let query = RouteQuery {
                model: &model,
                policy: &policy,
                lanes: &lanes,
                stream: request.stream,
                sample: Usage {
                    input: request.input,
                    output: request.output,
                    ..Default::default()
                },
                tried: &HashSet::new(),
                seed: &seed,
                continuity: session.as_deref().map(routing::Continuity::Scoped),
                exclusions: &exclusions,
                ceiling: None,
            };
            let preview = routes.preview(&query)?;
            let available = !preview["selected"].is_null();
            let route_reason = (!available).then(|| {
                let mut reasons = preview["rows"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|v| v["weight"] != 0)
                    .filter_map(|v| v["reason"].as_str());
                let first = reasons.next().unwrap_or_default();
                guidance(if reasons.all(|v| v == first) {
                    first
                } else {
                    ""
                })
            });
            let covered = f.funds.cover(reserve);
            let mut conversions = vec![];
            for l in &lanes {
                if !exclusions.contains_key(&l.id)
                    && let Some(wire) = crate::bridge::mode(&request, l).converted()
                    && !conversions.contains(&wire)
                {
                    conversions.push(wire)
                }
            }
            let mut quote = json!({
                "model": request.alias,
                "price_version": model["priceId"],
                "agreement_version":agreement_version,"agreement":model["rate"]["agreement"],
                "currency": "USD",
                "reserve": usd(reserve),
                "available": f.available().map(usd),
                "required": required,
                "conversions": conversions,
                "constraint": f.constraint,
                "limits": f.limits.iter().filter(|v|v["scope"]!="project").collect::<Vec<_>>(),
                "budget_ok": f.check(reserve).is_ok(),
                "capacity_ok": issue_capacity.is_none(),
                "capacity_reason": issue_capacity.map(|e|e.message),
                "price_ok": price_ok,
                "limit_ok": limit_ok,
                "route_available": available,
                "route_reason":route_reason,
                "session_route":preview["continuity"]["state"],
                "input_estimate": request.context_estimate(),
                "reservation_input":request.input,
                "price_window":model["rate"]["priceWindow"],
                "service_reserve_bps":if model["rate"]["serviceBps"].is_null(){V::Null}else{json!(crate::tariff::max_service(&model["rate"]))},
                "batch_bps":if batch{model["rate"]["batch"]["bps"].clone()}else{V::Null},
                "time_zone":model["rate"]["timeZone"],
                "max_output": request.output,
                "history_estimate": request.chain.history,
                "first_content_limit_ms": (first_wait>0).then_some(first_wait),
                "preference": preference.unwrap_or("default"),
                "redactions": redactions,
                "request_rules": extension_trace,
                "subscription_reserve": usd(covered),
                "wallet_reserve": usd(if f.funds.wallet {reserve-covered} else {0})
            });
            if count == 0
                && let Some(issue) = issue
            {
                quote["conversion_issue"] = json!(issue.message);
            }
            if model["rate"]["mode"] == "variant" || model["rate"]["mode"] == "metered" {
                quote["selection"] = model["rate"].clone();
            }
            return Ok(Prepared::Quote(quote));
        }
        if !price_ok {
            return Err(Error::new(
                409,
                "price_changed",
                "价格已更新，请重新估算费用",
            ));
        }
        if !limit_ok {
            return Err(Error::new(
                402,
                "request_limit_exceeded",
                "预留费用超过您设置的单次上限",
            ));
        }
        if count == 0 {
            if let Some(e) = issue {
                return Err(e);
            }
            if !lanes.is_empty() {
                return Err(Error::new(
                    400,
                    "capability_unavailable",
                    reason.map_or(
                        "没有支持本次输入、输出上限和能力要求的线路",
                        |v| guidance(v),
                    ),
                ));
            }
            return Err(Error::new(503, "no_route", "没有支持本次请求的可用线路"));
        }
        let ticket = ledger::admit(
            db,
            &key,
            &model,
            Admit {
                endpoint: &request.endpoint,
                stream: request.stream,
                input: request.input,
                output: request.output,
                idem: h.idem.as_deref(),
            },
        )?;
        Ok(Prepared::Forward(Arc::new(Plan {
            batch: None,
            request,
            key,
            model,
            lanes,
            policy,
            ticket,
            exclusions,
            seed,
            session,
            identity: who,
            remote,
            first_wait,
            redactions,
            extension_trace,
        })))
    }
}
