import {version} from '../src/version.js';
import { createApp } from '../src/app.js';
import { shutdown } from '../src/runtime.js';
import { seed } from './demo-data.js';
import { fixture } from './provider.js';

const f=await fixture({delay:46});
const app=createApp({demo:true,memory:true,allow:[f.url]});
try {
  const stats=seed(app.ctx,f.url);
  let url;
  try {url=await app.listen(Number(process.env.NICEAPI_DEMO_PORT??4199));}
  catch(error){
    if(error.code!=='EADDRINUSE'||process.env.NICEAPI_DEMO_PORT)throw error;
    url=await app.listen(0);
  }
  shutdown(app,f.close);
  console.log('NiceAPI v'+version+'  ·  '+url+'  ·  本机演示');
  console.log('仅使用模拟服务，关闭后清空。样例模型 '+stats.models+' 个，请求 '+stats.rows+' 条。');
  process.send?.({url});
} catch(e) {
  await app.close();
  await f.close();
  console.error(e.code==='EADDRINUSE'?'端口已用，请设置 NICEAPI_DEMO_PORT':e.message);
  process.exitCode=1;
}
