import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

test('控制台全部模块能由浏览器入口加载，跨页面没有重复事件或表单注册',async()=>{
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>null}});
  try {
    const {groups,screen,handler}=await import('../public/modules.js');
    const modules=[];
    for(const group of groups){
      const parts=await group.load();
      modules.push(...parts);
      const exported=k=>parts.flatMap(m=>Object.keys(m[k]??{})).sort();
      assert.deepEqual(group.views.split(' ').filter(Boolean).sort(),exported('views'));
      assert.deepEqual(group.actions.split(' ').filter(Boolean).sort(),exported('actions'));
      for (const key of exported('views'))assert.equal(screen(key),group);
      for (const key of exported('actions'))assert.equal(handler(key),group);
      if(group.style)assert.ok(readFileSync(new URL('../public/'+group.style+'.css',import.meta.url)).length);
    }
    const root=new URL('../public/',import.meta.url);
    for(const namespace of ['views','actions','forms']){
      const all=modules.flatMap(m=>Object.keys(m[namespace]??{}));
      const duplicates=all.filter((item,i)=>all.indexOf(item)!==i);
      assert.deepEqual(duplicates,[],namespace+' must be unique');
    }
    const registered=readFileSync(new URL('modules.js',root),'utf8');
    for(const name of readdirSync(root).filter(x=>x.endsWith('.js'))){
      const code=readFileSync(new URL(name,root),'utf8');
      if(/export const (views|actions|forms)\s*=/.test(code))assert.ok(registered.includes("'./"+name+"'"),name);
    }
    const result=spawnSync(process.execPath,['--check','public/app.js'],{encoding:'utf8',cwd:new URL('..',import.meta.url)});
    assert.equal(result.status,0,result.stderr);
  }finally{delete globalThis.localStorage;}
});
