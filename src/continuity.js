import { check, flag, id, sha, now } from './lib.js';
import { totalIn } from './money.js';

// Only a random opaque response handle is exposed to a tenant. No chat content
// or clear upstream response IDs are retained. Provider sessions are not
// interchangeable across accounts, even if they serve the same alias.
export const continuitySchema=`
CREATE TABLE IF NOT EXISTS response_links (
  digest TEXT PRIMARY KEY, origin TEXT NOT NULL, project TEXT NOT NULL REFERENCES projects(id),
  key TEXT NOT NULL REFERENCES keys(id), model TEXT NOT NULL REFERENCES models(name),
  channel TEXT NOT NULL REFERENCES channels(id), epoch INTEGER NOT NULL, upstream TEXT NOT NULL,
  context INTEGER NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS link_expiry ON response_links(expires);
CREATE INDEX IF NOT EXISTS link_owner ON response_links(key);
CREATE INDEX IF NOT EXISTS link_model ON response_links(model);
CREATE INDEX IF NOT EXISTS link_channel ON response_links(channel);
`;
const hour=3600000;
const epoch=(db,c)=>db.setting('channel_epoch:'+c)??1;
const validId=s=>typeof s==='string'&&/^resp_nice_[A-Za-z0-9_-]{16,90}$/.test(s);
function notFound(condition) {
  check(condition,'该续接标识不存在或已失效，请改用完整历史输入','response_not_found',404);
}
function foreignHandle(value) {
  check(!value,'此网关没有为当前密钥绑定该上游资源，请直接提供内容','unbound_resource',400);
}
function handles(body) {
  foreignHandle(body.conversation!=null||body.prompt!=null);
  if(Array.isArray(body.input))for(const item of body.input) {
    foreignHandle(item?.type==='item_reference'||item?.file_id!=null||item?.container_id!=null);
    if(Array.isArray(item?.content))for(const p of item.content)foreignHandle(p?.file_id!=null||p?.type==='item_reference');
  }
  for(const tool of body.tools??[]) {
    foreignHandle(tool?.type==='file_search'||tool?.vector_store_ids!=null||
      typeof tool?.container==='string'||tool?.container?.file_ids!=null||tool?.server_label&&tool?.connector_id);
  }
}
export function bindContext(db,key,model,req,lanes) {
  const b=req.body;
  if(req.endpoint==='chat'||req.endpoint==='completion'){
    check(!flag(b.store,false),'对话存储需使用已开启续接的 Responses 模型','storage_disabled',400);
    return lanes;
  }
  if(!['responses','countResponses'].includes(req.endpoint))return lanes;
  handles(b);
  check(!flag(b.background,false),'后台任务未启用，请使用同步或流式响应','background_unsupported',400);
  const storing=flag(b.store,false);
  check(!req.counting||!storing,'计数操作无法保存会话');
  const hours=model.tuning.continuationHours;
  const prev=b.previous_response_id;
  check(hours||(!storing&&prev==null),'该模型没有启用会话续接，请传完整输入','storage_disabled',403);
  if(!req.counting)b.store=storing;
  req.chain={key:key.id,project:key.project,prev,hours,store:storing};
  if (prev!=null) {
    notFound(validId(prev));
    const hash=sha(prev);
    const link=db.get('SELECT * FROM response_links WHERE digest=? AND key=? AND project=? AND model=?',hash,key.id,key.project,model.name);
    notFound(link && Math.min(link.expires,link.issued+hours*hour)>now() && epoch(db,link.channel)===link.epoch);
    lanes=lanes.filter(l=>l.channel===link.channel&&l.upstream===link.upstream&&l.target?.provider==='openai');
    notFound(lanes.length===1);
    req.input+=link.context;
    check(req.input<=100000000,'会话过长，请精简历史输入','context_limit',400);
    req.history=link.context;
    req.chain.remote=db.vault.open(link.origin,'response:'+hash);
  }
  if(storing)req.chain.handle=id('resp_nice');
  return lanes;
}

// Capture one ID for created, in_progress and completed frames. Emit the
// completed frame only after both the link and its receipt are committed.
export function mapResponse(req,state,payload) {
  if(req.endpoint!=='responses'||!req.chain)return;
  const {prev,store,handle}=req.chain;
  if(payload.previous_response_id!=null)payload.previous_response_id=prev??null;
  if(!store)return;
  check(typeof payload.id==='string'&&payload.id.length>0&&payload.id.length<=512&&
    (!state.remoteId||state.remoteId===payload.id),'上游未返回稳定的会话标识','invalid_response',502);
  check(payload.store!==false,'上游没有保存该会话','storage_unsupported',502);
  state.remoteId=payload.id;
  payload.id=handle;
}
export function remember(db,req,final) {
  if(final.status!=='ok'||!req.chain?.store||!final.remoteId)return;
  const {handle,project,key,hours}=req.chain;
  const {channel,upstream,usage}=final;
  // Never create a mapping for the replacement credential if it changed
  // while the provider processed the request.
  if(epoch(db,channel.id)>channel.version)return;
  const config=db.get('SELECT tuning FROM models WHERE name=? AND archived=0',req.alias);
  if(!config||!JSON.parse(config.tuning).continuationHours||db.setting('policy:'+project)?.stateless||
    db.get('SELECT revoked FROM keys WHERE id=?',key)?.revoked)return;
  const at=now(),hash=sha(handle);
  const context=Math.min(100000000,usage?totalIn(usage)+usage.output:req.input+req.output);
  const sealed=db.vault.seal(final.remoteId,'response:'+hash);
  db.run('DELETE FROM response_links WHERE digest IN (SELECT digest FROM response_links WHERE expires<=? LIMIT 128)',at);
  db.run('INSERT INTO response_links(digest,origin,project,key,model,channel,epoch,upstream,context,issued,expires) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    hash,sealed,project,key,req.alias,channel.id,epoch(db,channel.id),upstream,context,at,at+hours*hour);
}
export function forget(db,key,handle) {
  notFound(validId(handle));
  const row=db.run('DELETE FROM response_links WHERE digest=? AND key=? AND project=?',sha(handle),key.id,key.project);
  notFound(row.changes===1);
  return {object:'niceapi.local_link',forgotten:true,deleted_upstream:false};
}
