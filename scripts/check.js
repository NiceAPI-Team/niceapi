import http from 'node:http';
const port=Number(process.env.NICEAPI_PORT||4198);
const base=process.env.NICEAPI_ORIGIN||'http://127.0.0.1:'+port;
const req=http.get({hostname:'127.0.0.1',port,path:'/healthz',headers:{host:new URL(base).host},timeout:3000},res=>{
  let text='';
  res.setEncoding('utf8');
  res.on('data',s=>{text+=s;});
  res.on('end',()=>{process.exitCode=res.statusCode===200&&text==='{"ok":true}'?0:1;});
});
req.on('timeout',()=>req.destroy());
req.on('error',()=>{process.exitCode=1;});
