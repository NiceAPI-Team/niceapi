import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../src/app.js';

test('retrying a busy loopback port starts workers once and closes without timers',async t=>{
  const running=createApp({memory:true,demo:true});
  const retry=createApp({memory:true,demo:true});
  t.after(async()=>{await retry.close();await running.close();});
  const used=new URL(await running.listen());
  let started=0;
  const monitor=retry.ctx.monitor;
  const original=monitor.start.bind(monitor);
  monitor.start=()=>{started++;original();};
  await assert.rejects(retry.listen(Number(used.port)),{code:'EADDRINUSE'});
  await assert.rejects(retry.listen(Number(used.port)),{code:'EADDRINUSE'});
  assert.equal(started,0);
  const actual=new URL(await retry.listen());
  assert.notEqual(actual.port,used.port);
  assert.equal(started,1);
  assert.ok((await (await fetch(new URL('/healthz',actual))).json()).ok);
});
