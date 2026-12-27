import {BlockList,isIP} from 'node:net';
import {check,choice,flag,list,record,str,uniq} from './lib.js';

const networks=new Map();
function contains(set,ip){
  const family=typeof ip==='string'&&!ip.includes('%')&&isIP(ip);
  return !!family&&set.check(ip,family===6?'ipv6':'ipv4');
}
export function compileNetworks(entries=[]) {
  const items=uniq(list(entries,80,'IP 网段').map(x=>str(x,'IP 网段',64)),'IP 网段');
  const cacheKey=JSON.stringify(items);
  if(networks.has(cacheKey))return networks.get(cacheKey);
  const set=new BlockList();
  for(const entry of items){
    const [ip,n,...other]=entry.split('/');
    const family=isIP(ip);
    check(family&&!ip.includes('%')&&!other.length,'请输入有效的 IPv4、IPv6 或 CIDR 网段');
    const bits=family===4?32:128;
    check(n==null||/^(?:0|[1-9]\d{0,2})$/.test(n)&&Number(n)<=bits,'CIDR 前缀长度无效');
    set.addSubnet(ip,n==null?bits:Number(n),family===4?'ipv4':'ipv6');
  }
  const result={items,has:ip=>contains(set,ip)};
  if(networks.size>=128)networks.delete(networks.keys().next().value);
  networks.set(cacheKey,result);
  return result;
}

// Only a direct peer explicitly declared as trusted may supply the forwarding
// chain. Walk from the application backwards, stopping at the first untrusted
// hop. A missing or ambiguous address must not satisfy an IP allowlist.
export function clientAddress(req,trusted){
  const peer=req.socket.remoteAddress;
  if(!trusted.items.length||!trusted.has(peer))return peer;
  const raw=req.headers['x-forwarded-for'];
  if(typeof raw!=='string'||raw.length>1024)return null;
  const chain=raw.split(',').map(a=>a.trim());
  if(chain.length>16)return null;
  for(let i=chain.length-1;i>=0;i--){
    const ip=chain[i];
    if(!isIP(ip)||ip.includes('%'))return null;
    if(!trusted.has(ip))return ip;
  }
  return null;
}
export function enforceSource(policy,address){
  if(!policy?.networks?.length)return;
  check(compileNetworks(policy.networks).has(address),'请求来源不在项目允许的网段内','source_denied',403);
}
export function validatePolicy(db,value={}) {
  const p=record(value);
  const modes=['off','block','mask'];
  const channels=uniq(list(p.channels??[],200,'允许渠道').map(x=>str(x,'渠道编号')),'允许渠道');
  for(const id of channels)check(db.get('SELECT 1 FROM channels WHERE id=? AND archived=0',id),'项目包含无效渠道');
  const secrets=choice(p.secrets??'off',modes,'凭据检查方式');
  const contact=choice(p.contact??'off',modes,'联系方式检查方式');
  const stateless=flag(p.stateless,false),batches=flag(p.batches,false);
  check(!(stateless&&batches),'无状态项目不能保存批量任务的输入和结果');
  return {networks:compileNetworks(p.networks).items,channels,secrets,contact,stateless,batches};
}
export const allowedChannel=(key,channel)=>{
  const ids=key?.rules?.protection?.channels;
  return !ids?.length||ids.includes(channel);
};
export const allowedLanes=(key,lanes)=>lanes.filter(l=>allowedChannel(key,l.channel));

const redactable=new Set(['input','prompt','text','content','instructions','system','query','documents','description','output']);
const uninspectable=new Set(['image_url','imageUrl','image','audio_url','video_url','inlineData','inline_data','fileData','file_data','audio','input_audio','file_id','media','source','attachment','attachments','cachedContent','cached_content','signature']);
const fileCalls=new Set(['transcription','translation','imageEdit']);
const markers=[
  ['secrets','key',/\b(?:nk_|sk-|rk-|gh[pousr]_|github_pat_|AIza)[A-Za-z0-9_.-]{16,512}(?![A-Za-z0-9_-])/g,'[KEY]'],
  ['secrets','bearer',/\bBearer[ \t]+[A-Za-z0-9_./+=-]{12,8192}/gi,'[BEARER]'],
  ['contact','email',/[a-zA-Z0-9_%+.-]{1,64}@[a-zA-Z0-9.-]{1,189}\.[a-zA-Z]{2,63}\b/g,'[EMAIL]'],
  ['contact','phone',/(?<!\d)(?:(?:\+?86)[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)/g,'[PHONE]']
];
export function protect(key,endpoint,body){
  const p=key.rules?.protection;
  if(!p)return;
  if(p.stateless)check(!body.store&&body.previous_response_id==null&&body.conversation==null&&body.cachedContent==null&&body.cached_content==null,
    '项目仅允许无状态请求','stateless_required',403);
  if(p.secrets==='off'&&p.contact==='off')return;
  check(!fileCalls.has(endpoint)&&body.previous_response_id==null,'文本保护无法校验文件或上游会话内容','uninspectable_input',403);
  const found={};
  let examined=0,chars=0;
  const inspect=(value,field,depth,opaque=false)=>{
    check(++examined<=30000&&depth<=48,'文本保护的结构检查达到上限','inspection_limit',413);
    if(value==null||typeof value==='boolean'||typeof value==='number')return value;
    if(typeof value==='string'){
      chars+=value.length;
      check(chars<=1048576,'文本保护单次最多检查 1,048,576 个字符','inspection_limit',413);
      if(p.secrets!=='off')check(!/-----BEGIN [A-Z ]{0,32}PRIVATE KEY-----|(?:nk_|sk-|rk-|gh[pousr]_|github_pat_|AIza)[\w.-]{512}/i.test(value),'输入包含无法安全替换的凭据','sensitive_input',403);
      for(const [category,label,re,tag] of markers)if(p[category]!=='off') {
        if(label==='email'&&!value.includes('@'))continue;
        value=value.replace(re,()=>{
          check(p[category]==='mask'&&!opaque&&redactable.has(field),
            '项目的数据保护规则拒绝了本次输入，请移除敏感信息后重试','sensitive_input',403);
          found[label]=(found[label]||0)+1;
          return tag;
        });
      }
      return value;
    }
    if(Array.isArray(value)){
      for(let i=0;i<value.length;i++)value[i]=inspect(value[i],field,depth+1,opaque);
    }else{
      check(!['image','image_url','input_image','input_audio','input_file','document','item_reference','file_search'].includes(value.type),
        '文本保护仅允许可检查的文本输入','uninspectable_input',403);
      for(const k of Object.keys(value)) {
        inspect(k,'',depth+1,true);
        check(!uninspectable.has(k)||value[k]==null,'文本保护无法检查文件、缓存或远程媒体','uninspectable_input',403);
        value[k]=inspect(value[k],k,depth+1,opaque||['tools','functions','tool_calls','tool_choice','response_format','metadata','arguments','functionCall','functionResponse'].includes(k));
      }
    }
    return value;
  };
  inspect(body,'',0);
  if(Object.keys(found).length)return found;
}
