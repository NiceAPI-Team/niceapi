import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { budget, usd, price, invoice, readUsage } from '../src/money.js';
import { saveProject, saveKey, changeSecret } from '../src/access.js';
import { admit, authorise, complete, refund, reconcile } from '../src/ledger.js';
import { saveChannel, batch, getModel, rollback } from '../src/catalog.js';
import { Router } from '../src/router.js';

const actor = { role:'admin', name:'test' };
const rate = { mode:'tokens', input:'1.25', output:'5', read:'0.125', write:'2.5', write1h:'4' };
function fixture(t) {
  const db = new Store({ memory:true });
  t.after(() => db.close());
  const ctx = { db, router:new Router() };
  const ch = saveChannel(ctx,'test',{ name:'A', provider:'openai', url:'https://example.org/v1', apiKey:'test-example' });
  const m = { name:'fast', rate, lanes:[{ channel:ch.id, upstream:'upstream' }] };
  batch(db,'test',{ models:[m] });
  const project = saveProject(db, actor, { name:'A', budget:'0.01' }).id;
  const issued = saveKey(db,actor,{ project, name:'test' });
  const key = authorise(db,issued.token);
  const model = getModel(db,'fast');
  const start = (idem, extra={}) => admit(db,{ key, model, input:1000, output:1000, stream:false, endpoint:'chat', idem, ...extra });
  return { db,key,model,project,start,issued };
}

test('decimal pricing rounds once and keeps receipt lines additive', () => {
  for (const n of ['0','0.000000001','0.125','1','100','1000000']) assert.equal(usd(budget(n)), n);
  assert.equal(usd(-1), '-0.000000001');
  const p = price({ ...rate, tier:{ above:100, input:'2', output:'8' } });
  const base = invoice(p,{input:90,read:10,output:50});
  assert.equal(base.amount,363750);
  assert.equal(base.tier,false);
  assert.equal(invoice(p,{input:101}).amount,202000);
  const fine = invoice(price({mode:'tokens',input:'0.000501',output:'0.000501'}),{input:1,output:1});
  assert.deepEqual(fine.lines.map(l=>l.amount),[1,0]);
  assert.equal(fine.amount,1);
  for (const bad of [-1,Infinity,'1e-3','',-0.5,null,'1.0000001']) assert.throws(() => price({ ...rate,input:bad }));
  assert.throws(()=>price({mode:'tokens',input:0,output:0}));
  assert.equal(invoice(price({mode:'free'}),{}).amount,0);
  assert.equal(invoice(price({mode:'request',each:'0.08'}),{}).amount,80000000);
});

test('provider accounting counts cache hits once and separates long writes', () => {
  assert.deepEqual(readUsage('openai',{prompt_tokens:30,prompt_tokens_details:{cached_tokens:5},completion_tokens:8}),{input:25,output:8,read:5,write:0,write1h:0});
  assert.deepEqual(readUsage('anthropic',{input_tokens:30,cache_read_input_tokens:5,cache_creation_input_tokens:40,cache_creation:{ephemeral_1h_input_tokens:12},output_tokens:8}),{input:30,output:8,read:5,write:28,write1h:12});
  assert.equal(readUsage('gemini',{promptTokenCount:30,candidatesTokenCount:12,thoughtsTokenCount:2}).output,14);
  assert.equal(readUsage('openai',{prompt_tokens:10,completion_tokens:2,prompt_tokens_details:{cached_tokens:30}}),null);
  assert.equal(readUsage('openai',{prompt_tokens:'10',completion_tokens:2}),null);
});

test('a held budget cannot be spent twice, including across key rotations', t => {
  const {db,start,key,issued}=fixture(t);
  const ticket=start('same');
  assert.throws(()=>start('same'),{code:'duplicate_request'});
  assert.throws(()=>start('other'),{code:'budget_exceeded'});
  const rotated=changeSecret(db,actor,key.id,{version:1},true);
  assert.throws(()=>authorise(db,issued.token),{status:401});
  assert.equal(authorise(db,rotated.token).id,key.id);
  assert.throws(()=>start('after',{key:authorise(db,rotated.token)}),{code:'budget_exceeded'});
  complete(db,ticket,{status:'failed',code:503});
  assert.equal(start().amount,9000000);
});

test('price snapshot, one-time settlement and conditional partial credit', t => {
  const {db,model,start}=fixture(t);
  const ticket=start();
  batch(db,'test',{models:[{...model,rate:{mode:'free'}}]});
  const result=complete(db,ticket,{status:'ok',code:200,usage:{input:100,output:10}});
  assert.equal(result.charged,175000);
  assert.throws(()=>complete(db,ticket,{status:'ok'}),{code:'already_settled'});
  const credit={note:'correct',amount:'0.0001',expected:175000};
  assert.equal(refund(db,'test',ticket.requestId,credit).charged,75000);
  assert.throws(()=>refund(db,'test',ticket.requestId,credit),{code:'conflict'});
  assert.throws(()=>refund(db,'test',ticket.requestId,{...credit,expected:75000}));
  rollback(db,'test',{name:'fast',priceId:model.priceId,version:2});
  assert.deepEqual(getModel(db,'fast').rate,model.rate);
  assert.equal(db.get('select count(*) n from prices').n,3);
});

test('missing usage and restarts leave holds that can only be resolved once', t => {
  const {db,start}=fixture(t);
  const first=start();
  const r=complete(db,first,{status:'ok',code:200});
  assert.equal(r.status,'review');
  assert.equal(r.held,9000000);
  assert.throws(()=>start(),{code:'budget_exceeded'});
  reconcile(db,'test',first.requestId,{action:'release',note:'上游确认免费'});
  assert.throws(()=>reconcile(db,'test',first.requestId,{action:'release',note:'again'}),{code:'already_settled'});
  const second=start();
  db.recover();
  assert.throws(()=>start(),{code:'budget_exceeded'});
  const result=reconcile(db,'test',second.requestId,{action:'confirm',note:'核对用量',usage:{input:100,output:100}});
  assert.equal(result.charged,625000);
  assert.equal(result.released,8375000);
});

test('invalid bulk publish is atomic, optimistic version detects stale edits', t => {
  const {db,model}=fixture(t);
  const free={...model,rate:{mode:'free'}};
  assert.throws(()=>batch(db,'test',{models:[free,{...model,name:'bad',version:0,lanes:[]}]}));
  assert.equal(getModel(db,'fast').version,1);
  const preview=batch(db,'test',{models:[free]},true);
  assert.equal(preview.changes[0].after,0);
  assert.equal(preview.changes[0].delta,-2750000);
  assert.equal(preview.changes[0].lines[0].kind,'free');
  assert.equal(getModel(db,'fast').version,1);
  batch(db,'test',{models:[free]});
  assert.throws(()=>batch(db,'test',{models:[model]}),{code:'conflict'});
});
