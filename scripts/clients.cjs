// Optional interoperability check. Resolve official SDKs via NODE_PATH. All
// clients use an ephemeral NiceAPI token and a loopback-only test provider.
const assert=require('node:assert/strict');
async function verify(){
  const {fixture}=await import('./provider.js');
  const {createApp}=await import('../src/app.js');
  const {seed}=await import('./demo-data.js');
  const {saveKey}=await import('../src/access.js');
  const upstream=await fixture({capture:true});
  const rust=process.argv.includes('--rust');
  const pending=[];
  const cleanup={after:fn=>pending.push(fn)};
  const runner=rust?await import('./rust/lab.mjs'):null;
  const dir=runner?.scratch(cleanup);
  const app=createApp({memory:!rust,dir,demo:true,allow:[upstream.url]});
  let closed=false;
  const native=global.fetch;
  const paths=[];
  try{
    seed(app.ctx,upstream.url);
    const {batch}=await import('../src/catalog.js');
    const channel=app.ctx.db.get("SELECT id FROM channels WHERE provider='openai' LIMIT 1").id;
    const models=['chat','responses'].map(dialect=>({name:'only-'+dialect,kind:'chat',rate:{mode:'request',each:'0.01'},
      lanes:[{channel,upstream:'chat-model',dialect}]}));
    batch(app.ctx.db,'Lin',{models});
    const apiKey=saveKey(app.ctx.db,{name:'Lin',role:'admin'},{name:'sdk-test',project:'default'}).token;
    let origin;
    if (rust) {
      await app.close();
      closed=true;
      origin=(await runner.launch(cleanup,dir,{NICEAPI_ALLOW_ORIGINS:upstream.url})).url;
    }else{
      origin=await app.listen();
    }
    global.fetch=(input,options)=>{
      const url=new URL(input.url||input);
      assert.equal(url.origin,origin);
      paths.push(url.pathname);
      return native(input,options);
    };
    for(const key of Object.keys(process.env))if(/^(?:ANTHROPIC|OPENAI|GEMINI|GOOGLE_|VERTEX)/.test(key)) delete process.env[key];
    const {OpenAI,toFile}=require('openai');
    const {Anthropic}=require('@anthropic-ai/sdk');
    const {GoogleGenAI}=require('@google/genai');
    const client=new OpenAI({baseURL:origin+'/v1',apiKey,maxRetries:0,fetch:global.fetch});
    const claude=new Anthropic({baseURL:origin,apiKey,maxRetries:0,fetch:global.fetch});
    const google=new GoogleGenAI({apiKey,vertexai:false,httpOptions:{baseUrl:origin,apiVersion:'v1beta'}});
    const messages=[{role:'user',content:'NiceAPI'}];
    const model='nova-chat';
    assert.ok((await client.models.list()).data.some(m=>m.id===model));
    assert.equal((await client.models.retrieve(model)).id,model);
    const answer=await client.chat.completions.create({model,messages,max_tokens:128});
    assert.ok(answer.choices[0].message.content);
    let text='',usage;
    for await(const event of await client.chat.completions.create({model,messages,stream:true,stream_options:{include_usage:true}})){
      text+=event.choices[0]?.delta?.content||'';
      if(event.usage)usage=event.usage;
    }
    assert.equal(text,answer.choices[0].message.content);
    assert.ok(usage.total_tokens>0);
    const response=await client.responses.create({model:'sample/respond',input:'Hi'});
    assert.ok(response.output_text);
    assert.equal((await client.responses.inputTokens.count({model:'sample/respond',input:'Hi'})).input_tokens,16);
    const bridged=await client.responses.create({model:'only-chat',input:'Hello'});
    assert.equal(bridged.output_text,text);
    const session=client.responses.stream({model:'only-chat',input:'Hello'});
    const final=await session.finalResponse();
    assert.equal(final.output_text,text);
    assert.ok(final.usage.total_tokens);
    const viaRes=await client.chat.completions.create({model:'only-responses',messages});
    assert.equal(viaRes.choices[0].message.content,text);
    const streamed=await client.chat.completions.stream({model:'only-responses',messages,stream_options:{include_usage:true}}).finalChatCompletion();
    assert.equal(streamed.choices[0].message.content,text);
    assert.equal(streamed.usage.total_tokens,171);
    console.log('OpenAI: two-way Chat and Responses translation including official final-response accumulators OK');
    const embedding=await client.embeddings.create({model:'vector-3',input:'hi',encoding_format:'float'});
    assert.ok(embedding.data[0].embedding.length>0);
    assert.equal((await client.moderations.create({model:'sample/moderation',input:'test'})).results[0].flagged,false);
    assert.ok((await client.completions.create({model:'sample/complete',prompt:'test'})).choices[0].text);
    const file=await toFile(Buffer.from('sample'),'voice.wav');
    assert.ok((await client.audio.transcriptions.create({model:'sample/transcription',file})).text);
    assert.ok((await client.audio.translations.create({model:'sample/translation',file})).text);
    const image=await toFile(Buffer.from('sample'),'sample.png');
    assert.ok((await client.images.edit({model:'sample/imageEdit',prompt:'test',image})).data[0].url);
    assert.ok((await client.images.generate({model:'sample/image',prompt:'test'})).data[0].url);
    assert.ok((await (await client.audio.speech.create({model:'sample/speech',voice:'alloy',input:'test'})).arrayBuffer()).byteLength>0);
    console.log('OpenAI: discovery, chat, SSE, responses, counting, embeddings, moderation, legacy and media OK');
    const claudeArgs={model:'lumen-pro',messages,max_tokens:200};
    const reply=await claude.messages.create(claudeArgs);
    assert.ok(reply.content[0].text);
    assert.equal((await claude.messages.countTokens({model:claudeArgs.model,messages})).input_tokens,14);
    let content='';
    for await(const event of await claude.messages.create({...claudeArgs,stream:true}))if(event.type==='content_block_delta')content+=event.delta.text;
    assert.equal(content,reply.content[0].text);
    console.log('Anthropic: messages, countTokens, content block SSE OK');
    const gem={model:'orbit-flash',contents:'NiceAPI'};
    const result=await google.models.generateContent(gem);
    assert.ok(result.text);
    assert.equal((await google.models.countTokens(gem)).totalTokens,15);
    let complete='';
    for await(const chunk of await google.models.generateContentStream(gem))complete+=chunk.text||'';
    assert.equal(complete,result.text);
    assert.equal((await google.models.get({model:gem.model})).name,'models/'+gem.model);
    const nativeEmb=await google.models.embedContent({model:'vector-3',contents:['a','b'],config:{outputDimensionality:8}});
    assert.deepEqual(nativeEmb.embeddings.map(x=>x.values.length),[8,8]);
    assert.equal(nativeEmb.usageMetadata.promptTokenCount,32);
    const openEmb=await client.embeddings.create({model:'vector-3',input:['a','b'],dimensions:8});
    assert.deepEqual(openEmb.data.map(x=>x.embedding.length),[8,8]);
    console.log('Google: model detail, generateContent, countTokens, stream and vectors OK');
    assert.equal(upstream.count,paths.length-3);
    const before=upstream.count;
    const endpoint='/v1/chat/completions';
    const rows=['first','second'].map(custom_id=>JSON.stringify({custom_id,url:endpoint,method:'POST',body:{model,messages,max_tokens:80}}));
    const input=await client.files.create({purpose:'batch',file:await toFile(Buffer.from(rows.join('\n')),'items.jsonl')});
    assert.equal((await client.files.retrieve(input.id)).filename,'items.jsonl');
    assert.equal((await client.files.list({purpose:'batch'})).data.length,1);
    const job=await client.batches.create({input_file_id:input.id,endpoint,completion_window:'24h'});
    assert.equal((await client.batches.list()).data[0].id,job.id);
    let state=job;
    for(let n=0;n<50&&state.status==='in_progress';n++){
      await new Promise(done=>setTimeout(done,80));
      state=await client.batches.retrieve(job.id);
    }
    assert.equal(state.request_counts.completed,2);
    const output=await client.files.content(state.output_file_id);
    const records=(await output.text()).trim().split('\n').map(JSON.parse);
    assert.deepEqual(records.map(x=>x.custom_id),['first','second']);
    assert.ok(records.every(x=>x.response.body.choices[0].message.content));
    assert.ok((await client.files.delete(state.output_file_id)).deleted);
    assert.ok((await client.files.delete(input.id)).deleted);
    assert.equal(upstream.count,before+2);
    console.log('OpenAI: JSONL upload, metadata, listing, batch creation, retrieval, download and deletion OK');
    assert.ok(upstream.calls.every(c=>!JSON.stringify(c.headers).includes(apiKey)));
    console.log('Verified',paths.length,'SDK requests through local HTTP');
  }catch(e){
    console.error('SDK check failed near',paths.at(-1),e.status||'',String(e.message).slice(0,250).replace(/nk_[\w-]+/g,'[redacted]'));
    console.error(e.stack?.split('\n').filter(l=>l.includes('clients.cjs:')).slice(0,2));
    process.exitCode=1;
  }finally{
    global.fetch=native;
    if(!closed)await app.close();
    for(const task of pending.reverse())await task();
    await upstream.close();
  }
}
verify().catch(()=>{process.exitCode=1;});
