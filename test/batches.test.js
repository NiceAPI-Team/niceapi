import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {lab,chat,admin} from './helper.js';
import {setRules} from '../src/teams.js';
import {changeSecret} from '../src/access.js';
import {getModel,batch} from '../src/catalog.js';
import {runItem} from '../src/batch-worker.js';
import {purge,recoverBatches} from '../src/batch-store.js';
import {now,day} from '../src/lib.js';

const endpoint='/v1/chat/completions';
const row=(label,i)=>({custom_id:'r-'+i,method:'POST',url:endpoint,body:{...chat,messages:[{role:'user',content:label}]}});
const requests=['batch-private-sample','second','third'].map(row);
async function suite(t,{policy={batches:true},mode='ok',auto=false,key,fixture}={}){
  const s=await lab(t,{app:{batchAuto:auto},key,fixture});
  const {db,ctx,url,k1}=s;
  setRules(db,'default',{protection:policy});
  s.model([s.channel(mode)]);
  const call=async(method,path,body,expected=200,token=k1.token,extra={})=>{
    const headers={authorization:'Bearer '+token,...extra};
    if(body&&!(body instanceof FormData)){
      headers['content-type']='application/json';
      body=JSON.stringify(body);
    }
    const r=await fetch(url+'/v1/'+path,{method,headers,body});
    const result=r.headers.get('content-type')?.startsWith('application/json;')?await r.json():await r.text();
    assert.equal(r.status,expected,path+' '+JSON.stringify(result?.error));
    return result;
  };
  const put=async(records=requests,status=200,options={})=>{
    const form=new FormData();
    const content=typeof records==='string'?records:records.map(x=>JSON.stringify(x)).join('\n');
    form.append('purpose','batch');
    form.append('file',new Blob([content]),'confidential.jsonl');
    for(const [k,v] of Object.entries(options))form.append(k,v);
    return call('POST','files',form,status);
  };
  const submit=(file,more={},status=200,headers)=>call('POST','batches',{input_file_id:file.id,endpoint,completion_window:'24h',...more},status,k1.token,headers);
  const get=(b,status,token)=>call('GET','batches/'+b.id,null,status,token);
  const content=async id=>(await call('GET','files/'+id+'/content')).trim().split('\n').filter(Boolean).map(JSON.parse);
  const remaining=async b=>(await call('GET','batches/'+b.id+'/remaining')).trim().split('\n').filter(Boolean).map(JSON.parse);
  const one=b=>runItem(ctx,b.id);
  return {...s,call,put,submit,get,content,remaining,one};
}
test('JSONL 在项目前置授权下加密保存，预检不收费，官方文件对象和生成结果仅归属提交密钥',async t=>{
  const s=await suite(t,{policy:{}});
  assert.equal((await s.put(requests,403)).error.code,'batch_disabled');
  assert.throws(()=>setRules(s.db,'default',{protection:{batches:true,stateless:true}}));
  setRules(s.db,'default',{protection:{batches:true,contact:'mask',secrets:'block'}});
  const input=await s.put([...requests,row('private@example.com',3)]);
  assert.equal(input.niceapi.redactions,1);
  assert.equal(input.niceapi.count,4);
  const read=await s.content(input.id);
  assert.equal(read.at(-1).body.messages[0].content,'[EMAIL]');
  assert.equal((await s.call('GET','files/'+input.id)).bytes,input.bytes);
  const other=s.key();
  await s.call('GET','files/'+input.id+'/content',null,404,other.token);
  const quote=await s.call('POST','batches/preview',{input_file_id:input.id,endpoint});
  assert.equal(quote.route_ready,4);assert.equal(quote.total,4);
  assert.ok(+quote.reserve_usd>0);
  assert.equal(s.fake.count,0);
  await s.submit(input,{max_total_usd:'0'},402);
  await s.submit(input,{price_version:quote.price_version+1},409);
  const config={metadata:{team:'private-metadata'},price_version:quote.price_version,max_total_usd:quote.reserve_usd};
  const headers={'Idempotency-Key':'keyA'};
  const b=await s.submit(input,config,200,headers);
  assert.equal((await s.submit(input,config,200,headers)).id,b.id);
  await s.submit(input,{},409,headers);
  assert.equal((await s.submit(input,{},409)).error.original,b.id);
  await s.call('DELETE','files/'+input.id,null,409);
  await s.get(b,404,other.token);
  await s.call('POST','batches/'+b.id+'/cancel',{},404,other.token);
  assert.equal((await s.call('GET','files')).data.length,1);
  assert.equal((await s.call('GET','batches')).data[0].metadata.team,'private-metadata');
  assert.equal(s.fake.count,0);
  for(let i=0;i<4;i++)await s.one(b);
  const done=await s.get(b);
  assert.equal(done.status,'completed');assert.equal(done.request_counts.completed,4);
  assert.equal(done.error_file_id,null);
  const data=await s.content(done.output_file_id);
  assert.equal(data.length,4);
  assert.equal(s.fake.count,4);
  for(const [i,item] of data.entries()){
    assert.equal(item.custom_id,read[i].custom_id);
    assert.ok(item.response.body.choices[0].message.content);
    assert.equal(s.read(item.response.request_id).status,'ok');
    assert.equal(item.niceapi.billing,'ok');
  }
  const raw=['batch_chunks','batch_files','batches','requests','audit'].map(table=>JSON.stringify(s.db.all('SELECT * FROM '+table))).join('|');
  for(const secret of ['confidential.jsonl','private-metadata',s.k1.token,'batch-private-sample','private@example.com'])assert.ok(!raw.includes(secret));
  await s.call('GET','files/'+done.output_file_id+'/content',null,404,other.token);
  const files=await s.call('GET','files?limit=1');
  assert.equal(files.has_more,true);
  assert.equal((await s.call('GET','files?after='+files.last_id)).data[0].id,input.id);
  assert.deepEqual(await s.remaining(done),[]);
  assert.ok((await s.call('DELETE','files/'+done.output_file_id)).deleted);
  assert.equal((await s.get(b)).output_file_id,null);
  await s.call('GET','files/'+done.output_file_id,null,404);
  purge(s.db,now()+day*2);
  assert.equal(s.db.get('SELECT count(*) n FROM batch_chunks').n,0);
  await s.get(b,404);
  assert.equal(s.db.get('SELECT count(*) n FROM requests').n,4);
});

test('文件级校验逐行定位重复编号、流式内容、格式、隐私规则和保留期，失败不写入半个文件',async t=>{
  const s=await suite(t,{policy:{batches:true,secrets:'block'}});
  for(const bad of [
    [requests[0],requests[0]],'{"method":"POST"}\ninvalid',
    [...requests,{...requests[0],custom_id:'last',url:'/v1/responses'}],
    [{...requests[0],body:{...chat,stream:true}}],
    [{...requests[0],body:{...chat,previous_response_id:'abc'}}],
    [{...requests[0],headers:{authorization:'bad'}}],
    [row('x'.repeat(256*1024),0)],Array.from({length:101},(_,i)=>row('test',i))
  ])assert.ok((await s.put(bad,400)).error.code);
  const issue=await s.put([requests[0],row('sk-abcdefghijklmnopqrstuvwxyz',10)],403);
  assert.match(issue.error.message,/第 2 行/);
  assert.ok(!JSON.stringify(issue).includes('sk-abc'));
  await s.put(requests,400,{'expires_after[anchor]':'created_at','expires_after[seconds]':'10'});
  assert.equal((await s.call('GET','files')).data.length,0);
  assert.equal(s.db.get('SELECT count(*) n FROM batch_chunks').n,0);
  assert.equal(s.fake.count,0);
});
test('首行在途时取消，等待已发出的上游结果入账，剩余文件排除所有受理过的请求',async t=>{
  const gate=Promise.withResolvers(),first=Promise.withResolvers();
  const s=await suite(t,{fixture:{override:async()=>{first.resolve();await gate.promise;return false;}}});
  const input=await s.put();
  const b=await s.submit(input);
  const work=s.one(b);
  await Promise.race([first.promise,delay(3000,null,{ref:false})]);
  try{
    assert.equal((await s.get(b)).niceapi.processing,true);
    const cancelled=await s.call('POST','batches/'+b.id+'/cancel',{});
    assert.equal(cancelled.status,'cancelling');
    await s.call('GET','batches/'+b.id+'/remaining',null,409);
  }finally{gate.resolve();}
  await work;
  const done=await s.get(b);
  assert.equal(done.status,'cancelled');
  assert.equal(done.request_counts.completed,1);
  assert.equal(done.niceapi.unsubmitted,2);
  assert.deepEqual(await s.remaining(b),requests.slice(1));
  assert.equal(s.fake.count,1);
  assert.equal(s.db.get("SELECT count(*) n FROM requests WHERE status='ok'").n,1);
  await s.call('DELETE','files/'+input.id);
  assert.equal((await s.get(b)).niceapi.remaining_file_available,false);
  await s.call('GET','batches/'+b.id+'/remaining',null,404);
});
test('自动队列恪守密钥频率限制，钥匙更换或定价改变后停下，不把原任务迁到新身份或价格',async t=>{
  const s=await suite(t,{auto:true,key:{rpm:1}});
  const b=await s.submit(await s.put());
  let state=await s.get(b);
  for(let i=0;i<50&&!state.niceapi.waiting_for;i++){await delay(25);state=await s.get(b);}
  assert.equal(state.niceapi.waiting_for,'rate_limit');
  assert.equal(s.fake.count,1);
  const m=getModel(s.db,'nice');
  batch(s.db,admin.name,{models:[{...m,rate:{...m.rate,input:'2'}}]});
  await s.one(b);
  const end=await s.get(b);
  assert.equal(end.status,'failed');
  const errors=await s.content(end.error_file_id);
  assert.equal(errors[0].error.code,'price_changed');
  assert.equal(end.niceapi.admitted,1);
  assert.deepEqual(await s.remaining(b),requests.slice(1));
  const b2=await s.submit(await s.put());
  const rotated=changeSecret(s.db,admin,s.k1.id,{version:1,graceMinutes:60},true);
  await s.one(b2);
  await s.get(b2,403);
  assert.equal((await s.get(b2,200,rotated.token)).status,'failed');
  assert.equal(s.fake.count,1);
});
test('上游失败项附带收据，不能被未发送下载混入，预算不足和过期项则保留为未受理',async t=>{
  const s=await suite(t,{mode:'invalid'});
  const b=await s.submit(await s.put());
  await s.one(b);
  s.db.run('UPDATE keys SET budget=0 WHERE id=?',s.k1.id);
  await s.one(b);
  s.db.run('UPDATE batches SET expires=? WHERE id=?',now()-1,b.id);
  await s.one(b);
  const end=await s.get(b);
  assert.equal(end.status,'expired');
  const [admitted,unpaid]=await s.content(end.error_file_id);
  assert.equal(admitted.niceapi.admitted,true);
  assert.ok(s.read(admitted.response.request_id));
  assert.equal(unpaid.niceapi.admitted,false);
  assert.equal(unpaid.error.code,'budget_exceeded');
  assert.deepEqual(await s.remaining(b),requests.slice(1));
  assert.equal(s.fake.count,1);
});
test('模拟重启时保留未决扣款，已派发项从不重发，剩余队列可以继续或因项目关闭取消',async t=>{
  const s=await suite(t);
  const b=await s.submit(await s.put());
  const response=await s.call('POST','chat/completions',chat);
  assert.ok(response.choices);
  const receipt=s.db.get('SELECT id FROM requests');
  s.db.run("UPDATE requests SET status='pending',charged=0,hold=reserved,ended=NULL,outcome=NULL WHERE id=?",receipt.id);
  s.db.run("UPDATE batches SET running=?,sent='[0]' WHERE id=?",receipt.id,b.id);
  s.db.recover();
  s.db.tx(()=>recoverBatches(s.db));
  s.db.tx(()=>recoverBatches(s.db));
  assert.equal(s.read(receipt.id).status,'review');
  assert.equal((await s.get(b)).request_counts.failed,1);
  await s.one(b);
  setRules(s.db,'default',{protection:{batches:false}});
  await s.one(b);
  await s.get(b,403);
  setRules(s.db,'default',{protection:{batches:true}});
  const done=await s.get(b);
  assert.equal(done.status,'cancelled');
  assert.equal((await s.content(done.error_file_id))[0].response.body.error.code,'restart_unknown');
  assert.deepEqual(await s.remaining(b),requests.slice(2));
  assert.equal(s.fake.count,2);
});
