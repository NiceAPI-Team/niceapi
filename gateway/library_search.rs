//! Build sparse TF-IDF vectors only for a bounded snapshot. Ranking runs off
//! the database thread and never leaves a persistent plaintext index.
use super::*;
use crate::error::number;
use std::collections::HashMap;

pub(super) struct Job {
    queries: Vec<String>,
    docs: Vec<(V, String)>,
    limit: usize,
    threshold: f64,
}
fn matches_filter(expr: &V, attr: &V, depth: u8) -> Result<bool> {
    if depth > 2 {
        return Err(Error::invalid("属性过滤最多嵌套两层"));
    }
    let op = text(expr, "type", 8)?;
    if matches!(op, "and" | "or") {
        exact(expr, &["type", "filters"])?;
        let parts = expr["filters"]
            .as_array()
            .filter(|x| (1..=8).contains(&x.len()))
            .ok_or_else(|| Error::invalid("请提供 1 至 8 个属性过滤条件"))?;
        let mut all = op == "and";
        for child in parts {
            let hit = matches_filter(child, attr, depth + 1)?;
            all = if op == "and" { all && hit } else { all || hit };
        }
        return Ok(all);
    }
    exact(expr, &["type", "key", "value"])?;
    let name = text(expr, "key", 64)?;
    let a = &attr[name];
    let b = &expr["value"];
    let scalar = |v: &V| v.is_number() || v.is_string() || v.is_boolean();
    let hit = match op {
        "eq" | "ne" if scalar(b) => (a == b) == (op == "eq"),
        "in" | "nin"
            if b.as_array()
                .is_some_and(|x| (1..=32).contains(&x.len()) && x.iter().all(scalar)) =>
        {
            b.as_array().is_some_and(|x| x.contains(a)) == (op == "in")
        }
        "gt" | "gte" | "lt" | "lte" if b.is_number() => {
            a.as_f64().zip(b.as_f64()).is_some_and(|(x, y)| match op {
                "gt" => x > y,
                "gte" => x >= y,
                "lt" => x < y,
                _ => x <= y,
            })
        }
        _ => return Err(Error::invalid("请核对属性过滤操作和比较值类型")),
    };
    Ok(!a.is_null() && hit)
}
fn throttle(db: &Store, key: String, limit: i64) -> Result<()> {
    let t = now();
    let bucket = db.setting(&key)?;
    let end = n(&bucket, "expires");
    let (count, expires) = if end <= t {
        (1, t + 60_000)
    } else {
        (n(&bucket, "count") + 1, end)
    };
    if count > limit {
        return Err(Error::new(
            429,
            "search_rate_limit",
            "文档检索过于频繁，请稍后再试",
        ));
    }
    db.set(&key, &json!({"count":count,"expires":expires}))
}
pub(super) fn prepare(db: &Store, k: &Access, f: &V, d: &V) -> Result<Job> {
    exact(
        d,
        &[
            "query",
            "max_num_results",
            "filters",
            "rewrite_query",
            "ranking_options",
        ],
    )?;
    if !d["rewrite_query"].is_null() && d["rewrite_query"] != false {
        return Err(Error::invalid("本站仅执行本地文本检索，不改写问题"));
    }
    let options = &d["ranking_options"];
    if !options.is_null() {
        exact(options, &["score_threshold", "ranker"])?
    }
    if !options["ranker"].is_null() && options["ranker"] != "auto" {
        return Err(Error::invalid("请选择 auto 排序"));
    }
    let threshold = if options["score_threshold"].is_null() {
        0.0
    } else {
        options["score_threshold"]
            .as_f64()
            .filter(|v| (0.0..=1.0).contains(v))
            .ok_or_else(|| Error::invalid("最低相关度应在 0 到 1 之间"))?
    };
    let limit = number(d, "max_num_results", 10, 1, 50)? as usize;
    let query = clean(k, json!({"query":d["query"],"metadata":d["filters"]}))?;
    let one = |v: &V| {
        v.as_str()
            .map(str::trim)
            .filter(|s| s.len() <= 1024 && s.chars().any(char::is_alphanumeric))
            .map(str::to_owned)
            .ok_or_else(|| Error::invalid("每条查询应包含文字或数字，最多 1024 字节"))
    };
    let queries = if let Some(v) = query["query"].as_array() {
        if !(1..=4).contains(&v.len()) {
            return Err(Error::invalid("请输入 1 至 4 条查询"));
        }
        v.iter().map(one).collect::<Result<Vec<_>>>()?
    } else {
        vec![one(&query["query"])?]
    };
    let filter = &d["filters"];
    if !filter.is_null() {
        matches_filter(filter, &V::Null, 0)?;
    }
    throttle(db, format!("library:rate:key:{}", k.id), 30)?;
    throttle(db, format!("library:rate:project:{}", k.project), 120)?;
    let mut docs = vec![];
    for link in links(f)? {
        if !filter.is_null() && !matches_filter(filter, &link["attributes"], 0)? {
            continue;
        }
        clean(
            k,
            json!({"filename":link["filename"],"metadata":link["attributes"]}),
        )?;
        let row = store::file(db, k, string(link, "id")?)?;
        docs.push((link.clone(), read(db, k, &row)?));
    }
    Ok(Job {
        docs,
        queries,
        limit,
        threshold,
    })
}

type Vector = HashMap<String, u32>;
fn cjk(c: char) -> bool {
    matches!(c as u32,0x3400..=0x9fff|0xf900..=0xfaff|0x20000..=0x323af|0x3040..=0x30ff|0xac00..=0xd7af)
}
fn vector(text: &str) -> Vector {
    let mut v = Vector::new();
    let mut word = String::new();
    let mut prev = None;
    for c in text.chars().chain(std::iter::once(' ')) {
        if c.is_alphanumeric() && !cjk(c) {
            word.extend(c.to_lowercase());
            prev = None;
            if word.len() >= 64 {
                *v.entry(std::mem::take(&mut word)).or_default() += 1;
            }
            continue;
        }
        if !word.is_empty() {
            *v.entry(std::mem::take(&mut word)).or_default() += 1
        }
        if cjk(c) {
            if let Some(a) = prev {
                *v.entry(format!("{a}{c}")).or_default() += 1
            }
            *v.entry(c.to_string()).or_default() += 1;
            prev = Some(c);
        } else {
            prev = None
        }
    }
    v
}
fn chunks(doc: &str) -> Vec<&str> {
    let mut ranges = vec![];
    let mut from = 0;
    while from < doc.len() {
        let rest = &doc[from..];
        let mut split = 0;
        let mut end = rest.len();
        for (i, (off, c)) in rest.char_indices().take(641).enumerate() {
            if i == 640 {
                end = if split > 0 { split } else { off };
                break;
            }
            if i >= 320 && matches!(c, '\n' | '。' | '！' | '？' | '.' | '!' | '?') {
                split = off + c.len_utf8()
            }
        }
        let chunk = &rest[..end];
        if !chunk.trim().is_empty() {
            ranges.push(chunk.trim())
        }
        if end == rest.len() {
            break;
        }
        from += chunk.char_indices().rev().nth(55).map_or(end, |(i, _)| i);
    }
    ranges
}
impl Job {
    pub(super) fn execute(self) -> V {
        let terms = vector(&self.queries.join(" "));
        // A lone shared CJK character often produces unrelated passages. Keep
        // single-character queries, but require a word or a bigram otherwise.
        let required: HashSet<_> = self
            .queries
            .iter()
            .flat_map(|q| {
                let v = vector(q);
                let single = v.len() == 1;
                v.into_keys()
                    .filter(move |t| single || t.chars().count() > 1 || !t.chars().any(cjk))
            })
            .collect();
        let mut freq = HashMap::<String, usize>::new();
        let mut blocks = vec![];
        for (info, doc) in &self.docs {
            for chunk in chunks(doc) {
                let v = vector(chunk);
                if v.is_empty() {
                    continue;
                }
                for word in v.keys() {
                    *freq.entry(word.clone()).or_default() += 1
                }
                blocks.push((info, chunk, v));
            }
        }
        let all = blocks.len() as f64;
        let weight = |word: &str, count: u32| {
            let idf =
                ((1.0 + all) / (1.0 + freq.get(word).copied().unwrap_or(0) as f64)).ln() + 1.0;
            (1.0 + (count as f64).ln()) * idf
        };
        let q_norm = terms
            .iter()
            .map(|(w, &n)| weight(w, n).powi(2))
            .sum::<f64>()
            .sqrt();
        let mut scored = vec![];
        for (file, chunk, v) in blocks {
            if !v.keys().any(|w| required.contains(w)) {
                continue;
            }
            let (mut norm, mut dot) = (0.0, 0.0);
            for (w, n) in v {
                let x = weight(&w, n);
                norm += x * x;
                if let Some(&q) = terms.get(&w) {
                    dot += x * weight(&w, q)
                }
            }
            if dot <= 0.0 {
                continue;
            }
            let score = ((dot / (q_norm * norm.sqrt())).min(1.0) * 1e6).round() / 1e6;
            if score >= self.threshold {
                scored.push((score, file, chunk))
            }
        }
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        let data:Vec<_>=scored.into_iter().take(self.limit).map(|(score,file,part)|json!({
            "file_id":file["id"],"filename":file["filename"],"attributes":file["attributes"],"score":score,
            "content":[{"type":"text","text":part}]
        })).collect();
        json!({"object":"vector_store.search_results.page","search_query":self.queries,"data":data,
            "has_more":false,"next_page":null,"retrieval":"local_sparse"})
    }
}
#[test]
fn chunk_boundaries_preserve_cjk_and_utf8() {
    let text = format!("{}末尾可检索", "甲".repeat(638));
    assert!(chunks(&text).iter().any(|s| s.contains("末尾可检索")));
    assert!(vector(&text).contains_key("检索"));
    assert_eq!(vector("Test API test")["test"], 2);
}
