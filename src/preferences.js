import {check,choice} from './lib.js';

// Only these policies share the same quality gates. Client preferences cannot
// select a channel, reduce the quality floor or bypass the project allowlist.
export const adaptivePolicies=['adaptive','latency','throughput','economy'];
export const policies=[...adaptivePolicies,'balanced','weighted','cost','sticky'];
export const priced=policy=>policy==='cost'||policy==='economy';
export const hasCost=model=>model.lanes.every(l=>!l.weight||l.cost);
export function preferences(model){
  if(!model.tuning?.allowPreference||!adaptivePolicies.includes(model.policy))return [];
  return adaptivePolicies.filter(policy=>!priced(policy)||hasCost(model));
}
export function preferred(model,headers){
  const raw=headers['x-niceapi-preference'];
  if(raw==null||raw==='default')return model;
  const policy=choice(raw,adaptivePolicies,'路由偏好');
  check(preferences(model).includes(policy),'此模型未开放该路由偏好，请查看模型目录','preference_unavailable',400);
  return {...model,policy};
}
