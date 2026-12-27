import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lab,chat } from './helper.js';

const rate={mode:'request',each:'0.015'};
const bearer=s=>({authorization:'Bearer '+s.k1.token});
const submit=(s,path,body)=>fetch(s.url+'/v1/'+path,{method:'POST',headers:{...bearer(s),cookie:'not-forwarded=1'},body});
function form(data={},name='file',file='private.wav') {
  const body=new FormData();
  for (const [k,v] of Object.entries({model:'nice',...data}))body.append(k,v);
  if(name)body.append(name,new Blob(['never-store-my-file']),file);
  return body;
}
test('转写与翻译支持 JSON 和字幕，重建表单，隐藏原文件名与 Cookie',async t=>{
  const s=await lab(t);
  const c=s.channel();
  s.model([c],{kind:'transcription',rate});
  s.model([c],{kind:'translation',rate,name:'other'});
  const first=await submit(s,'audio/transcriptions',form({language:'zh',prompt:'keep-private-text'}));
  assert.equal(first.status,200);
  assert.match((await first.json()).text,/演示/);
  const req=s.fake.calls[0];
  assert.equal(req.body.model,'up-0');
  assert.equal(req.body.language,'zh');
  assert.equal(req.headers.cookie,undefined);
  assert.deepEqual(req.files,[{key:'file',name:'upload-3.wav',size:19,type:'audio/wav'}]);
  const row=s.read(first);
  assert.equal(row.charged,15000000);
  assert.doesNotMatch(JSON.stringify(row),/private|never-store|keep-private/);
  const second=await submit(s,'audio/translations',form({model:'other',response_format:'vtt'}));
  assert.equal(second.status,200);
  assert.match(second.headers.get('content-type'),/^text\/plain/);
  assert.match(await second.text(),/演示/);
  assert.equal(s.read(second).endpoint,'translation');
});
test('图片编辑只发送重建的白名单，多张输入只计一次，校验蒙版、字段和重试',async t=>{
  const s=await lab(t);
  s.model([s.channel('fail'),s.channel()],{kind:'imageEdit',rate});
  const data=form({prompt:'white chair'},'image[]','x.jpg');
  data.append('image[]',new Blob(['2']),'y.webp');
  data.append('mask',new Blob(['3']),'z.png');
  const r=await submit(s,'images/edits',data);
  assert.equal(r.status,200);
  assert.match((await r.json()).data[0].url,/demo-image/);
  assert.equal(s.read(r).charged,15000000);
  assert.equal(s.fake.count,2);
  assert.equal(s.fake.calls[1].body.model,'up-1');
  assert.deepEqual(s.fake.calls[1].files.map(f=>f.type),['image/jpeg','image/webp','image/png']);
  const duplicated=form({prompt:'x'},'image','x.png');
  duplicated.append('model','nice');
  const mask=form({prompt:'x'},'image','x.png');mask.append('mask',new Blob(['oops']),'m.jpg');
  for(const invalid of [form({prompt:'x'},'image','x.exe'),form({n:2,prompt:'x'},'image','x.png'),
    form({stream:true,prompt:'x'},'image','x.png'),form({prompt:'x',arbitrary:42},null),duplicated,mask,form({},'image','x.png')]){
    assert.equal((await submit(s,'images/edits',invalid)).status,400);
  }
  assert.equal((await s.call({model:'nice'},'/v1/images/edits')).status,415);
  assert.equal(s.fake.count,2);
});
test('上传中出现非字幕内容时冻结而非直接扣款',async t=>{
  const s=await lab(t,{fixture:{override:(_,res)=>{res.writeHead(200,{'content-type':'text/plain'});res.end('{"error":"secret"}');return true;}}});
  s.model([s.channel()],{kind:'transcription',rate});
  const r=await submit(s,'audio/transcriptions',form({response_format:'srt'}));
  assert.equal(r.status,502);
  assert.equal(s.read(r).status,'review');
  assert.doesNotMatch(await r.text(),/secret/);
});
test('流式旧版补全正常结算、终止并保留对外名，审核走独立按次价',async t=>{
  const s=await lab(t);
  const c=s.channel('split');
  s.model([c],{kind:'completion'});
  s.model([c],{name:'filter',kind:'moderation',rate});
  const prompt={model:'nice',prompt:'hello'};
  assert.equal((await s.call({...prompt,best_of:2},'/v1/completions')).status,400);
  const r=await s.call(prompt,'/v1/completions');
  assert.equal(r.status,200);
  assert.equal((await r.json()).object,'text_completion');
  assert.equal(s.fake.calls[0].body.max_tokens,1000);
  const stream=await s.call({...prompt,stream:true},'/v1/completions');
  const text=await stream.text();
  assert.match(text,/"text"/);
  assert.match(text,/\[DONE\]/);
  assert.doesNotMatch(text,/up-0|prompt_tokens/);
  assert.equal(s.read(stream).status,'ok');
  assert.ok(s.read(stream).ttft!=null);
  assert.equal(s.read(stream).charged,s.read(r).charged);
  const mod=await s.call({model:'filter',input:'safe'},'/v1/moderations');
  assert.equal((await mod.json()).results[0].flagged,false);
  assert.equal(s.read(mod).charged,15000000);
});
test('三种原生计数须显式启用，按协议路由，不注入生成参数或计入生成速度',async t=>{
  const s=await lab(t);
  const channels=[s.channel(),s.channel('claude','anthropic'),s.channel('gemini','gemini')];
  s.model(channels);
  const first=await s.call(chat,'/v1/messages/count_tokens');
  assert.equal(first.status,403);assert.equal((await first.json()).type,'error');
  assert.equal(s.fake.count,0);
  s.model(channels,{version:1,tuning:{allowCount:true}});
  const contents=[{role:'user',parts:[{text:'你好'}]}];
  for (const [endpoint,path,request,field,amount] of [
    ['countMessages','/v1/messages/count_tokens',{model:'nice',messages:chat.messages},'input_tokens',14],
    ['countGenerate','/v1beta/models/nice:countTokens',{generateContentRequest:{model:'models/nice',contents}},'totalTokens',15],
    ['countResponses','/v1/responses/input_tokens',{model:'nice',input:'Hello'},'input_tokens',16]
  ]) {
    const r=await s.call(request,path,{'x-niceapi-max-usd':'0'});
    assert.equal(r.status,200);
    assert.equal((await r.json())[field],amount);
    const row=s.read(r);
    assert.equal(row.charged,0);assert.equal(row.reserved,0);
    assert.equal(row.cost,null);assert.equal(row.input,0);assert.equal(row.endpoint,endpoint);
    assert.equal(JSON.parse(row.trail)[0].sample,'ignore');
    const sent=s.fake.calls.at(-1);
    assert.equal(sent.body.max_tokens,undefined);
    assert.equal(sent.body.max_output_tokens,undefined);
    if(field==='totalTokens'){
      assert.equal(sent.body.generateContentRequest.model,'models/up-2');
      assert.match(sent.path,/up-2:countTokens$/);
      assert.equal(sent.body.generationConfig,undefined);
    }
    const quote=await s.call({endpoint,request,model:'nice'},'/v1/estimate');
    assert.equal((await quote.json()).reserve,'0');
  }
  assert.equal(s.fake.count,3);
  const google=await s.call(null,'/v1beta/models/nice');
  assert.ok((await google.json()).supportedGenerationMethods.includes('countTokens'));
  assert.equal((await (await s.call(null,'/v1/models/nice')).json()).id,'nice');
  assert.equal((await s.call(null,'/v1/models/private')).status,404);
  assert.equal((await s.call({contents,generateContentRequest:{contents}},'/v1beta/models/nice:countTokens')).status,400);
});
test('单次上传字节和跨请求容量均有上限，拒绝前不触达上游',async t=>{
  const s=await lab(t,{app:{maxBody:1400,incomingLimit:300}});
  s.model([s.channel()],{kind:'translation',rate});
  assert.equal((await submit(s,'audio/translations',form({prompt:'o'.repeat(400)}))).status,503);
  assert.equal((await submit(s,'audio/translations',form({prompt:'x'.repeat(1800)}))).status,413);
  assert.equal(s.ctx.incoming,0);assert.equal(s.fake.count,0);
});
