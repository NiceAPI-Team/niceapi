import test from 'node:test';
import {publicContract} from '../scripts/public-contract.mjs';
import {lab,chat} from './helper.js';
import {modelKinds} from '../src/protocol.js';
import {setRules} from '../src/teams.js';
import {refund} from '../src/ledger.js';

test('下载的 OpenAPI 入口逐项发起实际 HTTP 请求，检查操作可用性和返回格式',async t=>{
  const s=await lab(t,{app:{batchAuto:false}}),channels=[s.channel('open'),s.channel('native','anthropic'),s.channel('native2','gemini')];
  setRules(s.db,'default',{protection:{batches:true}});
  const hidden='never-document-test';
  for(const kind of modelKinds){
    const name=kind==='chat'?'nice':kind;
    s.model(kind==='chat'?channels:[channels[0]],{name,kind,rate:{mode:'request',each:'0.012345'},tuning:{allowCount:true,continuationHours:2,allowPreference:true}});
  }
  s.model([channels[0]],{name:hidden});
  s.model([channels[2]],{kind:'embedding',name:'native-vector'});
  await publicContract(t,s,chat,hidden,id=>{
    const original=s.read(id);
    refund(s.db,'owner',original.id,{amount:'0.000000001',expected:original.charged,note:'contract'});
  });
});
