use crate::{
    adapter,
    db::now,
    error::{Error, Result},
    money::{Usage, invoice},
    monitor::Job,
    routing::Sample,
    server::App,
    stream::{Decoder, Frames},
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::time::{Duration, Instant};

#[derive(Default)]
struct Reading {
    first: Option<i64>,
    http: Option<u16>,
    usage: Option<Usage>,
    retry: i64,
}
async fn read(app: &App, job: &Job, r: &mut Reading, t: Instant) -> Result<()> {
    let lane = &job.probe.lane;
    let req = &job.probe.request;
    let mut reply = adapter::build(&app.net, req, lane)?
        .send()
        .await
        .map_err(adapter::transport)?;
    let http = reply.status().as_u16();
    r.http = Some(http);
    if http == 429 {
        let retry = reply
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(10);
        r.retry = retry.clamp(1, 300) * 1000;
    }
    if !reply.status().is_success() {
        return Err(adapter::status(http));
    }
    if !req.stream {
        let answer = adapter::decode(reply, lane, req, &job.id).await?;
        r.usage = answer.usage;
        let data = axum::body::to_bytes(answer.response.into_body(), 2 << 20)
            .await
            .map_err(|_| adapter::invalid())?;
        let value: V = serde_json::from_slice(&data).map_err(|_| adapter::invalid())?;
        let message = &value["choices"][0]["message"];
        if !["content", "reasoning_content", "reasoning"]
            .into_iter()
            .any(|k| message[k].as_str().is_some_and(|v| !v.trim().is_empty()))
        {
            return Err(adapter::invalid());
        }
        return Ok(());
    }
    if !reply
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/event-stream"))
    {
        return Err(adapter::invalid());
    }
    let mut frames = Frames::default();
    let mut decoder = Decoder::new(req, lane, &job.id);
    let mut bytes = 0;
    loop {
        let chunk = reply.chunk().await.map_err(adapter::transport)?;
        let eof = chunk.is_none();
        if let Some(b) = chunk {
            bytes += b.len();
            if bytes > 2 << 20 {
                return Err(adapter::invalid());
            }
            frames.append(&b)?;
        }
        while let Some(frame) = frames.next(eof)? {
            let _ = decoder.decode(frame)?;
            if decoder.visible && r.first.is_none() {
                r.first = Some(t.elapsed().as_millis() as i64)
            }
            if decoder.done {
                r.usage = decoder.usage;
                if !decoder.visible {
                    return Err(adapter::invalid());
                }
                return Ok(());
            }
        }
        if eof {
            return Err(adapter::invalid());
        }
    }
}
async fn superseded(app: &App, job: &Job) {
    loop {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let key = job.plan["id"].clone();
        let version = job.plan["version"].clone();
        if !app
            .db
            .call(move |db| {
                db.exists(
                    "SELECT 1 FROM monitors WHERE id=? AND version=? AND enabled=1",
                    params![key.as_str(), version.as_i64()],
                )
            })
            .await
            .unwrap_or(false)
        {
            return;
        }
    }
}
pub async fn execute(app: App, job: Job) -> Result<V> {
    let t = Instant::now();
    let mut r = Reading::default();
    let opts = &job.plan["options"];
    let limit = opts["timeout"]
        .as_u64()
        .unwrap_or(15)
        .clamp(2, 90)
        .min(job.probe.lane.timeout);
    let mut error = tokio::select! {
        res=read(&app,&job,&mut r,t)=>res.err().map(|e|e.code),
        _=tokio::time::sleep(Duration::from_secs(limit))=>Some("upstream_timeout"),
        _=superseded(&app,&job)=>Some("cancelled")
    };
    let ended = now();
    let elapsed = t.elapsed().as_millis() as i64;
    let rate = job.probe.lane.cost.as_ref().ok_or_else(Error::internal)?;
    let mut cost = None;
    if r.usage.is_some() || error.is_none() && rate["mode"] != "tokens" {
        match invoice(rate, r.usage.unwrap_or_default()) {
            Ok(b) => cost = Some(b.amount),
            Err(_) => error = Some("amount_out_of_range"),
        }
    }
    let over = cost.is_some_and(|v| v > job.probe.planned) || error == Some("amount_out_of_range");
    let status = match error {
        None => "ok",
        Some("cancelled") => "cancelled",
        _ => "failed",
    };
    let accounted = cost.unwrap_or(job.probe.planned);
    let input = r.usage.map(Usage::total_in);
    let output = r.usage.map(|v| v.output);
    let tps = r.first.zip(output).and_then(|(first, n)| {
        if elapsed > first && n > 1 {
            Some((n - 1) as f64 * 1000.0 / (elapsed - first) as f64)
        } else {
            None
        }
    });
    let a = app.clone();
    app.db.write(move|db|{
        let plan=&job.plan;
        let mid=plan["id"].as_str().ok_or_else(Error::internal)?;
        let version=plan["version"].as_i64();
        let updated=db.execute("UPDATE measurements SET ended=?,status=?,error=?,http=?,ttft=?,tps=?,elapsed=?,cost=?,accounted=?,input=?,output=? WHERE id=? AND ended IS NULL",
            params![ended,status,error,r.http,r.first,tps,elapsed,cost,accounted,input,output,job.id])?;
        if updated!=1{return Err(Error::conflict())}
        let current=db.exists("SELECT 1 FROM monitors WHERE id=? AND version=? AND enabled=1",params![mid,version])?;
        if current{
            if over{
                db.execute("UPDATE monitors SET enabled=0,due=NULL,reason='overrun',version=version+1 WHERE id=?",[mid])?;
            }else{
                db.execute("UPDATE monitors SET failures=CASE WHEN ?1='ok' THEN 0 WHEN ?1='failed' THEN failures+1 ELSE failures END,reason=NULL WHERE id=?2",params![status,mid])?;
            }
        }
        let p=job.probe;
        let model=&p.request.alias;
        let applied=current&&!over&&status!="cancelled"&&plan["options"]["participate"]==true;
        db.audit(&job.actor,"monitor.finish",mid,json!({"measurement":job.id,"status":status,"error":error,"over":over,"superseded":!current}))?;
        if applied{
            a.routes.observe(&p.lane.id,p.lane.version,model,Sample{at:ended,active:true,latency:elapsed,first:r.first,tps,success:status=="ok",retry_ms:r.retry});
        }else if !current||over{a.routes.forget_checks(model,&p.lane.id)}
        Ok(json!({"id":job.id,"applied":applied,"started":job.started,"ended":ended,"stream":p.request.stream,"status":status,"error":error,"http":r.http,"elapsed":elapsed,"ttft":r.first,"tps":tps,"cost":cost,"accounted":accounted,"input":input,"output":output,"over":over}))
    }).await
}
