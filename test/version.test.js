import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {lab} from './helper.js';
import {version} from '../src/version.js';

test('package, setup screen, OpenAPI document and upstream client identify the same version',async t=>{
  const m=JSON.parse(readFileSync(new URL('../package.json',import.meta.url)));
  assert.equal(version,m.version);
  assert.match(version,/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.[1-9]\d*)?$/);
  const x=await lab(t);
  x.model([x.channel()]);
  const session=await (await fetch(x.url+'/api/session',{headers:{'x-niceapi':'1'}})).json();
  assert.equal(session.version,version);
  assert.equal((await (await fetch(x.url+'/openapi.json')).json()).info.version,version);
  await x.call();
  assert.equal(x.fake.calls[0].headers['user-agent'],'NiceAPI/'+version);
});
