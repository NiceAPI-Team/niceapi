import {check,choice,integer,modelName,parse,sha,str} from './lib.js';
import {usd} from './money.js';
import {fundingReceipt} from './subscriptions.js';

// Keep this projection independent of the operator log. A caller can only see
// requests belonging to the same logical key and project, even after rotation.
const columns='id,model,endpoint,stream,started,ended,elapsed,ttft,status,outcome,http,hold,reserved,charged,price';
const detailColumns=columns+',usage,receipt,rate,trail';
const statuses=['pending','ok','failed','partial','cancelled','review','released','confirmed'];
const filter=' FROM requests WHERE key=? AND project=?';
const found=row=>{
  check(row,'找不到该请求记录','request_not_found',404);
  return row;
};
const summary=row=>({
  object:'request',id:row.id,model:row.model,endpoint:row.endpoint,stream:!!row.stream,
  started_ms:row.started,ended_ms:row.ended,elapsed_ms:row.elapsed,first_content_ms:row.ttft,
  status:row.status,outcome:row.outcome,http_status:row.http,
  billing:{currency:'USD',price_version:row.price,reserved:usd(row.reserved),held:usd(row.hold),charged:usd(row.charged)}
});

function receipt(db,row){
  const r=summary(row);
  const bill=row.receipt?parse(row.receipt):null,source=fundingReceipt(db,row);
  r.usage=row.usage?parse(row.usage):null;
  const trail=row.trail?parse(row.trail):[];
  r.converted_to=trail.at(-1)?.bridge??null;
  r.first_content_switched=trail.length>1&&!!trail[0].firstLimit&&['first_content_timeout','empty_response'].includes(trail[0].error);
  r.billing={
    ...r.billing,legacy_total_only:!!bill?.legacy,rate:parse(row.rate),long_context:bill?.tier??null,
    lines:(bill?.lines??[]).map(({kind,spec,quantity,unit,amount})=>({kind,spec,quantity,unit,amount:usd(amount)})),
    before_credits:usd(bill?.amount??0),uncovered:usd(bill?.uncovered??0),
    credits:(bill?.credits??[]).map(({at,amount})=>({at_ms:at,amount:usd(amount)})),
    funding:{plan:usd(source.covered),wallet:usd(source.wallet),standard:usd(source.base),
      plan_held:usd(source.planHeld),wallet_held:usd(source.walletHeld),
      standard_held:usd(row.hold-source.planHeld-source.walletHeld)}
  };
  if(row.endpoint==='video'){
    const job=db.get('SELECT id,phase FROM video_tasks WHERE request=?',row.id);
    if(job)r.task={id:job.id,status:job.phase};
  }
  return r;
}

export function receipts(db,key,path,q,headers) {
  const scope=[key.id,key.project];
  if(path!=='/v1/requests'){
    const handle=path.slice('/v1/requests/'.length);
    const lookup=handle==='by-idempotency-key';
    const value=lookup?sha(str(headers['idempotency-key'],'Idempotency-Key',160)):handle;
    const clause=lookup?' AND dedup=?':' AND id=?';
    return receipt(db,found(db.get('SELECT '+detailColumns+filter+clause,...scope,value)));
  }
  const limit=integer(Number(q.get('limit')??20),'每页条数',1,100);
  let sql='SELECT '+columns+filter;
  const args=[...scope];
  if(q.has('model')){sql+=' AND model=?';args.push(modelName(q.get('model')));}
  if(q.has('status')){sql+=' AND status=?';args.push(choice(q.get('status'),statuses,'状态'));}
  if(q.has('before')){
    const pivot=found(db.get('SELECT started,id'+filter+' AND id=?',...scope,q.get('before')));
    sql+=' AND (started,id)<(?,?)';args.push(pivot.started,pivot.id);
  }
  const rows=db.all(sql+' ORDER BY started DESC,id DESC LIMIT ?',...args,limit+1);
  const more=rows.length>limit;
  if(more)rows.pop();
  return {object:'list',data:rows.map(summary),has_more:more,next_before:more?rows.at(-1).id:null};
}
