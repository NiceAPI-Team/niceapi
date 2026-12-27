const assert=require('node:assert/strict');
const {browserTest}=require('./browser.cjs');

function controls(page) {
  const modal=page.locator('dialog[open]');
  const act=(name,host=page)=>host.locator('[data-action="'+name+'"]:visible').first().click();
  const field=(name,host=modal)=>host.locator('[name="'+name+'"]').first();
  const submit=(host=modal)=>host.locator('[type=submit]:visible').last().click();
  const closed=()=>modal.waitFor({state:'hidden'});
  const nav=async route=>{
    await page.locator('nav [href="#'+route+'"]').click();
    await page.locator('nav [href="#'+route+'"][aria-current=page]').waitFor();
    await page.locator('main:not([aria-busy=true]) h1').first().waitFor();
  };
  const title=async label=>modal.locator('#dialog-title').filter({hasText:label}).waitFor();
  return {modal,act,field,submit,closed,nav,title};
}
async function demo({page,ready,app,capture}) {
  const {modal,act,field,submit,closed,nav,title}=controls(page);
  const {db}=app.ctx;
  await ready();
  await act('metric');await page.locator('.chart-dot').waitFor();
  await page.locator('[data-action=group][data-value=channel]').click();
  await page.locator('.rank table th').first().getByText('渠道').waitFor();
  await page.keyboard.press('Control+k');
  await field('command').fill('模型广场');
  await page.keyboard.press('Enter');
  await page.locator('.model-card').first().waitFor();
  await act('compare');await modal.locator('#comparison tbody tr').first().waitFor();
  await act('quote',modal);await modal.locator('.price-result').waitFor();
  await act('close',modal);
  console.log('Dashboard, command palette, rate comparison and receipts OK');
  await nav('models');
  await act('simulate');
  await title('路由模拟');
  await modal.locator('.route-line').first().waitFor();
  await field('exclude').check();
  await modal.getByText('模拟停用').first().waitFor();
  await capture('simulator',1366,920,false);
  await act('close',modal);
  await act('edit-model');
  await title('编辑模型');
  const name=await field('name').inputValue();
  const original=db.get('SELECT version FROM models WHERE name=?',name).version;
  await field('selloutput').fill('13.75');
  await submit();
  await modal.getByText(/近 7 天用量回放/).waitFor();
  await capture('price-preview',1366,920,false);
  await submit();await closed();
  assert.equal(db.get('SELECT version FROM models WHERE name=?',name).version,original+1);
  await act('model-menu');await act('versions',modal);
  await title('版本与恢复');await act('restore-price',modal);
  await submit();await modal.getByText('确认发布').waitFor();await submit();await closed();
  assert.equal(db.get('SELECT version FROM models WHERE name=?',name).version,original+2);
  console.log('Live route simulation, seven-day price replay and restore OK');
  await nav('channels');
  await act('new-channel');
  await field('name').fill('New upstream');
  await submit();
  await title('检测与发现');
  await modal.locator('.discovery-row').first().waitFor();
  await act('found-model',modal);
  await title('创建模型');
  await field('name').fill('test-model');
  await field('sellinput').fill('1');await field('selloutput').fill('3');
  await field('policy').selectOption('adaptive');
  await act('add-lane',modal);
  await modal.locator('[name=l1upstream]').fill('nova');
  await submit();await modal.getByText('确认发布').waitFor();await submit();await closed();
  assert.ok(db.get("SELECT 1 FROM models WHERE name='test-model'"));
  console.log('Channel setup, discovery and model publish OK');
  await nav('keys');
  await act('new-key');
  await field('name').fill('UI workflow');await field('budget').fill('2');
  await submit();await title('密钥已生成');
  assert.match(await modal.locator('#one-key').innerText(),/^nk_/);
  await act('try-once',modal);
  const f=page.locator('[data-form=prompt]');
  await f.waitFor();
  assert.match(await field('token',f).inputValue(),/^nk_/);
  await act('check-key',f);await page.locator('#key-info:not([hidden])').waitFor();
  await field('model',f).selectOption('nova-mini');
  await field('second',f).selectOption('nova-chat');
  const pinned=[];
  page.on('request',req=>{if(req.url().endsWith('/v1/chat/completions'))pinned.push(req.headers()['x-niceapi-price-version']);});
  await act('estimate',f);
  await page.getByText('预检结果').first().waitFor();
  await submit(f);
  await page.locator('.response').last().getByText('已完成').waitFor();
  await page.locator('.response [data-action=receipt]').nth(1).waitFor();
  assert.equal(await page.locator('.response pre').count(),2);
  assert.ok(pinned.length===2 && pinned.every(v=>Number(v)>0));
  await capture('play-comparison',1440,980,false);
  await act('receipt',page.locator('.response').first());await title('用量收据');
  await act('refund',modal);await field('note').fill('自动测试核对');
  await submit();await title('用量收据');
  assert.match(await modal.locator('.price-result').innerText(),/\$0/);
  await act('close',modal);
  console.log('Single-view credential handoff, estimate, concurrent streams and credit OK');
  await nav('home');await act('review-list');
  await page.locator('table.logs-table tr[data-action]').first().click();
  await title('用量收据');await act('review',modal);await field('note').fill('测试释放');await submit();
  await title('用量收据');await act('close',modal);
  await nav('projects');await act('new-project');await field('name').fill('Web QA');await field('budget').fill('50');
  await submit();await closed();await page.getByText('Web QA').first().waitFor();
  await nav('health');await page.getByText('线路实测').waitFor();
  await nav('audit');await act('audit-detail');await modal.locator('pre').waitFor();await act('close',modal);
  await nav('settings');await act('snippet');await title('接入示例');
  await modal.locator('[data-value=python]').click();assert.match(await modal.locator('#snippet').innerText(),/os.environ/);
  await act('close',modal);
  await page.setViewportSize({width:390,height:844});
  await act('menu');await page.locator('nav [href="#logs"]').click();
  await act('clear-log');
  await page.locator('.mobile-record').first().click();await title('用量收据');
  await capture('receipt-mobile',390,844,false);
  await act('close',modal);
  await act('menu');await page.locator('nav [href="#models"]').click();
  await act('edit-model');await title('编辑模型');
  await capture('edit-mobile',390,844,false);
  assert.ok(await modal.evaluate(el=>el.scrollWidth-el.clientWidth<=2));
  console.log('Reconciliation, projects, health, audit, code examples and mobile drawers OK');
}
async function fresh({page,app,capture,provider,ready}) {
  const {act,field,submit,modal,closed,title}=controls(page);
  await page.locator('[data-form=setup]').waitFor();
  await capture('setup',1360,900,false);
  await field('token',page).fill(app.ctx.setup);
  await field('name',page).fill('Workspace');
  await field('password',page).fill('test-only-fixture-password');
  await submit(page);await ready();
  await act('new-channel');
  await field('name').fill('Local fixture');
  await field('url').fill(provider.url+'/v1');await field('noKey').check();
  await submit();
  await modal.locator('.discovery-row').first().waitFor();
  await act('found-model',modal);await title('创建模型');await field('sellmode').selectOption('free');
  await submit();await modal.getByText('确认发布').waitFor();await submit();await closed();
  await act('new-key');await field('name').fill('fresh');
  await submit();await title('密钥已生成');await act('try-once',modal);
  const f=page.locator('[data-form=prompt]');await f.waitFor();await field('prompt',f).fill('A test message');
  await submit(f);
  await page.locator('.response [data-action=receipt]').waitFor();
  assert.equal(app.ctx.db.get('SELECT count(*) n FROM requests WHERE status=?','ok').n,1);
  await act('account');await act('logout',modal);
  await page.locator('[data-form=login]').waitFor();
  console.log('Empty production-style database through first invocation and sign-out OK');
}
async function security({page,ready,origin,app}) {
  const {act,field,submit,modal,closed,title}=controls(page);
  const {totp}=await import('../src/security.js');
  const pass='workspace-ui-only-two-factors';
  const setup=page.locator('[data-form=setup]');
  await setup.waitFor();
  const token=app.ctx.setup;
  await field('token',setup).fill(token);
  await field('name',setup).fill('站长');
  await field('password',setup).fill(pass);
  await submit(setup);await ready();
  await act('account');await act('security',modal);await title('账号安全');
  await act('mfa-action',modal);await field('current').fill(pass);
  await submit();await title('扫描二维码');
  const qr=modal.locator('canvas[width]');
  await qr.waitFor();
  const key=await modal.locator('#enroll-key').textContent();
  if (process.env.NICEAPI_CHECK_QR) {
    const jsQR=require('jsqr');
    const {width,pixels}=await qr.evaluate(c=>({width:c.width,pixels:Array.from(c.getContext('2d').getImageData(0,0,c.width,c.height).data)}));
    const read=jsQR(Uint8ClampedArray.from(pixels),width,width);
    assert.ok(read,'could not decode QR matrix');
    const uri=new URL(read.data);
    assert.ok(uri.protocol==='otpauth:'&&uri.host==='totp'&&uri.searchParams.get('secret')===key);
    assert.equal(decodeURIComponent(uri.pathname),'/NiceAPI:站长@'+new URL(origin).hostname);
    console.log('Offline QR decoded independently OK');
  }
  const bits=Array.from(key,c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  const raw=Buffer.from(bits.match(/.{8}/g).map(v=>parseInt(v,2)));
  await field('code').fill(totp(raw,Math.floor(Date.now()/30000)));
  await submit();await title('保存恢复码');
  const codes=await modal.locator('#rescue-list code').allTextContents();
  assert.equal(codes.length,8);
  await act('close',modal);await closed();
  await act('account');await act('logout',modal);
  const login=page.locator('[data-form=login]');
  await field('name',login).fill('站长');await field('password',login).fill(pass);
  await submit(login);await field('code',login).fill(codes[0]);await submit(login);await ready();
  await act('account');await act('security',modal);await modal.getByText('还剩 7 组',{exact:false}).waitFor();
  await modal.locator('[data-value=disable]').click();await field('current').fill(pass);
  await field('code').fill(codes[1]);await submit();await closed();
  await act('account');await act('security',modal);await modal.getByText('未启用').first().waitFor();
  console.log('Two-factor enrollment, QR, recovery, rotation and disabling OK');
}
async function migration({page,app,provider,ready,capture}) {
  const {act,field,submit,modal,closed,title,nav}=controls(page);
  const setup=page.locator('[data-form=setup]');
  await field('token',setup).fill(app.ctx.setup);
  await field('name',setup).fill('Owner');await field('password',setup).fill('test-only-fixture-password');
  await submit(setup);await ready();
  await nav('channels');await act('migrate-new-api');
  let sent=0;
  page.on('request',req=>{if(req.url().includes('/api/imports/preview'))sent++;});
  const upload=(name,data)=>field('plan').setInputFiles({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  await upload('old.json',{channels:[{key:'fixture-only-blocked'}]});
  await submit();await modal.locator('.form-error:visible').waitFor();
  assert.equal(sent,0);
  await upload('draft.niceapi.json',{format:'niceapi-draft-1',group:'default',warnings:[],models:[
    {name:'my-test',kind:'chat',rate:{mode:'request',each:'0.01'},lanes:[{ref:'3',weight:10,priority:1,upstream:'test'}]}],
    channels:[{ref:'3',name:'Source',provider:'openai',wasEnabled:true,url:provider.url+'/v1'}]});
  await field('prefix').fill('old-');
  await submit();await modal.getByText('确认迁入草稿').waitFor();
  await capture('migration-preview',1360,920,false);
  await submit();await title('已保存迁入配置');
  await act('close',modal);await closed();
  await act('edit-channel');await field('noKey').check();await field('enabled').check();await submit();await closed();
  await act('draft-list');await title('迁入草稿');await act('draft-edit',modal);await title('创建模型');
  assert.equal(await field('name').inputValue(),'old-my-test');
  assert.equal(await field('selleach').inputValue(),'0.01');
  assert.equal(await field('enabled').isChecked(),false);
  await field('enabled').check();await submit();await modal.getByText('确认发布').waitFor();await submit();await closed();
  assert.equal(app.ctx.db.get('SELECT count(*) n FROM model_drafts').n,0);
  assert.equal(app.ctx.db.get('SELECT enabled FROM models').enabled,1);
  assert.equal(provider.count,0);
  console.log('Migration wizard: rejected raw export locally, staged and reviewed model without a vendor call OK');
}
async function team({page,app,ready,capture}) {
  const {act,nav,field,modal,closed,title,submit}=controls(page);
  await ready();await nav('projects');
  await act('edit-project');await field('prepaid').check();await submit();await closed();
  await nav('wallet');await act('adjust');
  await field('amount').fill('5');await field('note').fill('test deposit');await submit();await closed();
  await act('vouchers');await act('issue-code',modal);
  await field('amount').fill('2.50');await submit();await title('兑换码已生成');
  const code=await modal.locator('#issued').textContent();await act('close',modal);
  await act('redeem');await field('token').fill(code);await submit();await closed();
  await page.getByText('兑换入账').first().waitFor();
  assert.equal(app.ctx.db.get('SELECT balance FROM wallets').balance,7500000000);
  await act('templates');await act('edit-plan',modal);await title('新建套餐模板');
  await field('name').fill('开发者月包');await field('quota').fill('25');
  await field('cycle').selectOption('hours');await field('hours').fill('5');
  await field('overage').selectOption('wallet');await submit();await title('套餐模板');
  await modal.getByText('开发者月包',{exact:true}).first().waitFor();
  await act('close',modal);await closed();
  const order=async()=>{
    await act('assign-plan');await title('发放套餐');await field('note').fill('demo grant');
    await submit();await modal.getByText('确认发放').first().waitFor();
    await submit();await title('套餐周期与续期记录');
  };
  await order();
  await act('close',modal);await closed();
  await page.locator('.plan-summary').getByText('开发者月包').waitFor();
  assert.ok(await page.locator('#toasts .toast.good').count()<=1);
  await page.locator('#toasts .toast').first().waitFor({state:'hidden'});
  await capture('wallet-active',1440,940,false);
  await capture('wallet-active-mobile',390,844);
  assert.ok(await page.locator('.movement-table').evaluate(t=>t.scrollWidth<=t.parentElement.clientWidth+1));
  await page.setViewportSize({width:1440,height:940});
  await order();await modal.getByText('待生效').waitFor();
  await act('end-plan',modal);await field('fallback').selectOption('base');
  await field('note').fill('fixture cancellation');await submit();await closed();
  assert.equal(app.ctx.db.get('SELECT count(*) n FROM subscriptions WHERE cancelled IS NOT NULL').n,2);
  console.log('Plan templates, active allowance, queued renewal and cancellation OK');
  await nav('projects');await act('invitations');await act('invite-create',modal);await submit();await title('邀请链接已生成');
  const link=await modal.locator('#issued').textContent();
  const other=await page.context().browser().newPage();
  try {
    other.setDefaultTimeout(5000);
    await other.goto(link);
    const form=other.locator('[data-form=join]');
    await field('name',form).fill('member-new');await field('password',form).fill('ui-test-invitation-only');
    assert.ok(!other.url().includes('ni_'));
    await submit(form);await other.locator('main h1').waitFor();
    assert.equal(await other.locator('nav [href="#channels"]').count(),0);
    assert.equal(await other.locator('[data-action=new-key]').count(),0);
  } finally {await other.close();}
  console.log('Prepayment, voucher, one-use invitation and read-only console OK');
}
async function studio({page,ready,capture,provider}){
  const {act,nav,field,submit,modal,title}=controls(page);
  await ready();await nav('play');
  const f=page.locator('[data-form=prompt]');
  await act('demo-key',f);
  await page.waitForFunction(()=>!!document.querySelector('[data-form=prompt] [name=token]')?.value);
  await field('model',f).selectOption('nova-mini');
  await field('carry',f).check({force:true});
  const calls=[];
  page.on('request',req=>{if(req.url().endsWith('/v1/chat/completions'))calls.push(req.postDataJSON().messages);});
  await submit(f);
  await page.locator('#thread-summary').getByText(/1 轮/).waitFor();
  await field('prompt',f).fill('第二轮');await submit(f);
  await page.locator('#thread-summary').getByText(/2 轮/).waitFor();
  assert.deepEqual(calls.map(a=>a.length),[1,3]);
  await act('thread-show');await title('本页对话上下文');
  await modal.getByText('第二轮').waitFor();await act('close',modal);
  await act('thread-forget',f);assert.ok(await page.locator('#thread-summary').isHidden());
  await page.locator('[data-action=play-mode][data-value=lab]').click();
  const g=page.locator('[data-form=lab]');
  await field('model',g).selectOption('sample/transcription');
  await field('asset',g).setInputFiles({name:'private-sample.wav',mimeType:'audio/wav',buffer:Buffer.from('fixture')});
  const before=provider.count;
  await act('lab-quote',g);await page.getByText('预检结果').waitFor();
  assert.equal(provider.count,before);
  await submit(g);
  await page.locator('#lab-output').getByText(/演示转写/).waitFor();
  assert.equal(provider.count,before+1);
  await page.evaluate(()=>window.scrollTo(0,0));
  await capture('lab',1440,980,true);
  await capture('lab-mobile',390,840,true);
  await page.setViewportSize({width:1340,height:900});
  await act('play-code');await title('接入示例');
  for(const lang of ['curl','powershell','node','python']){
    await modal.locator('[data-action=language][data-value='+lang+']').click();
    assert.match(await modal.locator('#snippet').textContent(),/voice.wav/);
    assert.doesNotMatch(await modal.locator('#snippet').textContent(),/nk_|private-sample/);
  }
  await act('close',modal);
  await field('model',g).selectOption('sample/respond');
  await field('endpoint',g).selectOption('countResponses');await submit(g);
  await page.locator('#lab-output').getByText(/input_tokens/).waitFor();
  await field('model',g).selectOption('sample/moderation');await submit(g);
  await page.locator('#lab-output').getByText(/flagged/).waitFor();
  await nav('home');await nav('play');
  assert.equal(await field('token',f).inputValue(),'');
  console.log('Local context, multipart preflight and send, mobile, SDKs and native counters OK');
}
async function policies({page,ready,app,capture}){
  const {nav,act,modal,field,submit,closed,title}=controls(page);
  await ready();await nav('projects');await act('edit-project');
  await modal.locator('summary').filter({hasText:'渠道范围与来源'}).click();
  await field('networks').fill('127.0.0.1\n2001:db8::/32');
  await field('dedicated').check();await field('allowChannel').check();
  await modal.locator('summary').filter({hasText:'数据保护'}).click();
  await field('secrets').selectOption('block');await field('contact').selectOption('mask');
  await field('stateless').check();
  await capture('policy',1440,985,false);
  await submit();await closed();
  const p=app.ctx.db.setting('policy:default');
  assert.ok(p.stateless&&p.networks.length===2&&p.channels.length===1&&p.contact==='mask');
  await nav('keys');await act('key-more');await act('rotate',modal);await title('轮换密钥');
  assert.equal(await field('graceMinutes').inputValue(),'0');
  await field('graceMinutes').selectOption('30');await submit();await title('密钥已生成');
  await modal.getByText(/旧密钥将在/).waitFor();await act('close',modal);
  await page.getByText('轮换过渡中').waitFor();await act('key-more');await act('retire-previous',modal);
  await title('结束过渡期');await submit();await closed();
  assert.equal(app.ctx.db.get('SELECT count(*) n FROM key_grace').n,0);
  console.log('IP, channel isolation and protection settings, key rollover and early retirement OK');
}
async function run() {
  for(const [fn,options] of [[demo,{demo:true}],[fresh,{demo:false}],[team,{demo:true}],[security,{demo:false}],[migration,{demo:false}],[studio,{demo:true}],[policies,{demo:true}]]) {
    if(process.argv[2]&&process.argv[2]!==fn.name)continue;
    await browserTest(async c=>{
      try {await fn(c);}
      catch(e) {
        const hint=await c.page.locator('.form-error:visible,.toast.bad:visible').allInnerTexts();
        console.error('UI error',hint,'route',new URL(c.page.url()).hash);
        throw e;
      }
    },options);
  }
}
run().catch(e=>{console.error(e.stack?.slice(0,1050));process.exitCode=1;});
