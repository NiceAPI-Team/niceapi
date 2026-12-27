import {$,$$,h,store,show,button,square,field,amount,numeric,input,select,def,note,pill} from './ui.js';
const valid=['image','imageEdit','video'];
const sound={silent:'无声',audio:'有声'};
const quality={auto:'自动',low:'低',medium:'中',high:'高',standard:'标准',hd:'高清'};
const dimensions={'480p':'480p','720p':'720p','1080p':'1080p','4k':'4K'};
export function specName(spec){
  const [size,q]=spec.split(':');
  return (size==='auto'?'自动尺寸':size)+' · '+(sound[q]||quality[q]||q);
}
function row(prefix,kind,spec,price) {
  const video=kind==='video';
  const [size,q]=(spec||(video?'720p:silent':'1024x1024:high')).split(':');
  return h`<div data-variant class="variant-row">
    ${field(video?'分辨率':'尺寸',video?select(prefix+'size',dimensions,size):input(prefix+'size',size,'auto','text',false,h`maxlength="12"`))}
    ${field(video?'音频':'质量',select(prefix+'quality',video?sound:quality,q))}
    ${field(video?'美元 / 秒':'美元 / 张',amount(prefix+'price',price??'','必填'))}
    ${square('remove-variant','trash','移除规格','','red')}</div>`;
}
export function variantEditor(prefix,kind,rate) {
  const variants=rate?.values||{};
  return h`<div class="rate-variants flow" ${rate?.mode==='variants'?'':'hidden'}>
    <small>每个组合只有一个单价。未列出的组合会在转发前拒绝。${kind==='video'?'按提交时明确指定的秒数预留。':'尺寸填宽x高，或 auto。自动尺寸、自动质量也需单独定价。'}</small>
    <div class="variant-rows">${Object.keys(variants).length?Object.entries(variants).map(([spec,value])=>row(prefix,kind,spec,value)):row(prefix,kind)}</div>
    <div>${button('add-variant','添加规格','plus','small',prefix)}</div></div>`;
}
export function addSpec(prefix,el){
  const target=$('.variant-rows',el.closest('.rate-editor'));
  if(target.childElementCount>=64)throw new Error('最多支持 64 个规格。');
  const host=document.createElement('div');
  show(host,row(prefix,store.variantKind));
  target.append(host.firstElementChild);
  $('input',target.lastElementChild).focus();
}
export function changeKind(f,kind){
  if(kind===store.variantKind)return;
  const videoChange=(kind==='video')!==(store.variantKind==='video');
  store.variantKind=kind;
  for (const r of $$('.rate-editor',f)) {
    const mode=$('select',r);
    const opt=mode.querySelector('[value=variants]');
    opt.disabled=opt.hidden=!valid.includes(kind);
    if(!valid.includes(kind)&&mode.value==='variants'){
      mode.value='request';
      $('.rate-request',r).hidden=false;
    }
    if(videoChange||!valid.includes(kind)){
      const holder=document.createElement('div');
      show(holder,variantEditor(r.dataset.prefix,kind));
      $('.rate-variants',r).replaceWith(holder.firstElementChild);
      $('.rate-variants',r).hidden=mode.value!=='variants';
    }
  }
}
export function readVariants(prefix){
  const values={};
  const r=$('[data-prefix="'+prefix+'"]');
  for(const row of $$('[data-variant]',r)){
    const get=name=>$('[name="'+prefix+name+'"]',row).value.trim();
    const size=get('size').toLowerCase(),quality=get('quality');
    if(!size||!quality||!get('price'))throw new Error('请填写每个规格和单价。');
    const spec=size+':'+quality;
    if(Object.hasOwn(values,spec))throw new Error('规格重复了，请检查 '+specName(spec));
    values[spec]=get('price');
  }
  if(!Object.keys(values).length)throw new Error('请添加至少一个规格。');
  return {mode:'variants',unit:store.variantKind==='video'?'second':'image',values};
}
export function variantFields(rate) {
  if(rate?.mode!=='variants')return '';
  const specs=Object.fromEntries(Object.keys(rate.values).map(spec=>[spec,specName(spec)]));
  return h`<div class="cols">${field('计价规格',select('spec',specs))}
    ${rate.unit==='second'?field('时长 · 秒',numeric('quantity',5,4,30)):''}</div>`;
}
export function compareFields(kind){
  const offers=store.data.models.filter(m=>m.enabled&&m.kind===kind&&m.rate.mode==='variants').map(m=>m.rate);
  if(!offers.length)return '';
  const values=Object.assign({},...offers.map(m=>m.values));
  return variantFields({...offers[0],values});
}
export const unitLabel=r=>r.unit==='second'?'秒':'张';
export const sampleTerms=d=>d.spec?{spec:d.spec,...(d.quantity?{quantity:+d.quantity}:{})}:{};
export function variantDetails(rate){
  return h`<div><h3>规格价表 · 美元 / ${unitLabel(rate)}</h3>
    <dl>${Object.entries(rate.values).map(([key,price])=>def(specName(key),'$'+price))}</dl></div>`;
}
