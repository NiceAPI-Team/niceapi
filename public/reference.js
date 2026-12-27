import {$,h,show,icon,section,select,button,square,searchBox,pill,table,note,empty,dialog} from './ui.js';

let definition,entries=[];
export async function reference(signal){
  if(!definition){
    const res=await fetch('/openapi.json',{signal});
    if(!res.ok)return note('接口索引暂时无法加载。','warn');
    definition=await res.json();
    entries=Object.entries(definition.paths).flatMap(([path,item])=>Object.entries(item).map(([method,d])=>({
      ...d,path,method:method.toUpperCase(),group:d.tags[0]
    })));
  }
  const groups=[...new Set(entries.map(e=>e.group))];
  return section('接口索引',h`<div class="ref-search">
    ${searchBox('api-filter','搜索路径、用途或操作名')}
    ${select('api-group',{'':'全部类别',...Object.fromEntries(groups.map(g=>[g,g]))},'','接口类别')}
    <small id="api-count">${entries.length} 个操作</small></div>
    <div id="api-index">${rows(entries)}</div>`,h`<a class="btn small" href="/openapi.json" download="niceapi-openapi.json">${icon('download',16)}下载 OpenAPI</a>`);
}
function rows(items){
  if(!items.length)return empty('search','没有符合条件的接口','可以搜索模型、任务、请求记录或接口路径。');
  return table(['方法','接口路径','用途',''],items.map(e=>h`<tr>
    <td>${pill(e.method,e.method==='GET'?'good':'blue')}</td>
    <td><button type="button" class="endpoint-path" data-action="api-detail" data-value="${e.operationId}"><code>${e.path}</code></button></td>
    <td>${e.summary}</td>
    <td><div class="actions">${square('copy','copy','复制接口地址',location.origin+e.path)}${square('api-detail','right','接口详情',e.operationId)}</div></td></tr>`),'reference-table');
}
const resolve=s=>s?.$ref?definition.components.schemas[s.$ref.split('/').at(-1)]:s;
const type=s=>s?.$ref?.split('/').at(-1)??(s?.format==='binary'?'文件':s?.type==='array'?'数组':s?.type??(s?.oneOf||s?.anyOf?'多种类型':'任意'));
function memberTable(raw){
  const schema=resolve(raw);
  const props=Object.entries(schema?.properties||{});
  if(!props.length)return '';
  return table(['字段','类型','说明'],props.map(([key,val])=>h`<tr><td><code>${key}</code> ${schema.required?.includes(key)?pill('必填','blue'):''}</td>
    <td>${type(val)}</td><td>${val.description||val.enum?.join(' · ')||(val.const!=null?'仅允许 '+val.const:'—')}</td></tr>`));
}
function detail(id){
  const e=entries.find(e=>e.operationId===id);
  if(!e)throw new Error('请刷新接口索引。');
  const body=Object.entries(e.requestBody?.content||{})[0];
  const results=Object.entries(e.responses['200'].content);
  const url=location.origin+e.path;
  dialog(e.summary,h`<div class="dialog-body">
    <div class="with-icon">${pill(e.method,e.method==='GET'?'good':'blue')}<code class="url">${url}</code>${square('copy','copy','复制接口地址',url)}</div>
    ${note(e.description||'使用 NiceAPI 访问密钥。请勿将密钥写入 URL。')}
    <div><small>认证方式</small><pre class="code-block">Authorization: Bearer $NICEAPI_KEY</pre></div>
    ${e.parameters.length?h`<h3>参数与请求头</h3>
      ${table(['名称','位置','说明'],e.parameters.map(p=>h`<tr><td><code>${p.name}</code> ${p.required?pill('必填','blue'):''}</td>
      <td>${{query:'查询',path:'路径',header:'请求头'}[p.in]}</td><td>${p.description}</td></tr>`))}`:''}
    ${body?h`<div class="split"><h3>请求体</h3>${pill(body[0])}</div>${memberTable(body[1].schema)}`:''}
    <div class="split"><h3>成功响应</h3><div class="actions">${results.map(([mime])=>pill(mime))}</div></div>
    ${memberTable(results[0][1].schema)||note('返回内容遵循对应的上游协议。')}
    <small>失败时读取 error.code 和 error.request_id。需要追踪时请保留原请求的 x-request-id。</small>
    </div><footer>${button('close','关闭') }${button('copy','复制接口地址','copy','primary',url)}</footer>`,'wide');
}
export const actions={'api-detail':detail};
function filter(){
  const term=$('[name=api-filter]').value.trim().toLowerCase(),group=$('[name=api-group]').value;
  const result=entries.filter(e=>(!group||group===e.group)&&[e.method,e.path,e.operationId,e.summary].join(' ').toLowerCase().includes(term));
  show($('#api-index'),rows(result));
  $('#api-count').textContent=result.length+' 个操作';
}
function onInput(el){if(el.name==='api-filter')filter();}
export {onInput as input};
export function change(el){if(el.name==='api-group')filter();}
