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
  await act('estimate',f);
  await page.getByText('预检结果').first().waitFor();
  await submit(f);
  await page.locator('.response').last().getByText('已完成').waitFor();
  await page.locator('.response [data-action=receipt]').nth(1).waitFor();
  assert.equal(await page.locator('.response pre').count(),2);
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
async function team({page,app,ready}) {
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
async function run() {
  for(const [fn,options] of [[demo,{demo:true}],[fresh,{demo:false}],[team,{demo:true}]]) {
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
