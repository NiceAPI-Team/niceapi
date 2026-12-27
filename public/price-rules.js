// The server and editor use identical fixed-point arithmetic. The visible
// prices are absolute USD rates. No adjustment is evaluated during a request.
export const tokenCells=['input','output','read','write','write1h'];
const labels={input:'普通输入',output:'输出',read:'缓存读取',write:'缓存写入',write1h:'1 小时写入'};
export function micro(value) {
  const m=/^(0|[1-9]\d{0,6})(?:\.(\d{1,6}))?$/.exec(String(value));
  if(!m)return null;
  const n=BigInt(m[1]+(m[2]||'').padEnd(6,'0'));
  return n<=1000000000000n?n:null;
}
export function printed(n) {
  if(n<0n||n>1000000000000n)throw new Error('调整后单价超出支持范围，请减少调幅。');
  const s=n.toString().padStart(7,'0');
  return (s.slice(0,-6)+'.'+s.slice(-6)).replace(/\.?0+$/,'');
}
const decimal=printed;
export function cells(rate) {
  if(rate.mode==='tokens'){
    const fields=tokenCells.map(key=>({key,label:labels[key],unit:'1M Token',path:[key]}));
    return rate.tier?[...fields,...tokenCells.map(key=>({key,label:labels[key]+' · 长上下文',unit:'1M Token',path:['tier',key]}))]:fields;
  }
  if(rate.mode==='request')return [{key:'each',path:['each'],label:'按次',unit:'次'}];
  if(rate.mode==='variants')return Object.keys(rate.values).map(key=>({key,label:key,unit:rate.unit==='image'?'张':'秒',path:['values',key]}));
  return [];
}
export function readCell(rate,cell){return cell.path.reduce((obj,key)=>obj?.[key],rate);}
export function setCell(rate,cell,value) {
  const target=cell.path.length===1?rate:rate[cell.path[0]];
  target[cell.key]=value;
}
function laneCost(rate,cell,cost){
  if(!cost)return null;
  if(cost.mode==='free')return 0n;
  if(rate.mode==='tokens'&&cost.mode==='tokens'){
    // A wholesale threshold need not be equal to the retail threshold.
    // Inspect both wholesale bands if this retail interval straddles them.
    const high=cell.path[0]==='tier';
    const lo=high?rate.tier.above+1:0;
    const hi=high?Infinity:rate.tier?.above??Infinity;
    const amounts=[];
    if(!cost.tier||lo<=cost.tier.above)amounts.push(micro(cost[cell.key]));
    if(cost.tier&&hi>cost.tier.above)amounts.push(micro(cost.tier[cell.key]));
    return amounts.includes(null)?null:amounts.reduce((a,b)=>a>b?a:b,0n);
  }
  if(cost.mode===rate.mode)return micro(readCell(cost,cell));
  if(rate.mode==='variants'&&cost.mode==='request'){
    const each=micro(cost.each);
    if(each==null)return null;
    // Video prices are per second. A flat procurement charge is most
    // expensive per second at the minimum permitted duration of 4 seconds.
    return rate.unit==='second'?(each+3n)/4n:each;
  }
  return null;
}
export function analyse(model,rate=model.rate){
  const lanes=model.lanes.filter(l=>l.weight>0);
  return cells(rate).map(cell=>{
    const costs=lanes.map(l=>laneCost(rate,cell,l.cost));
    const known=costs.filter(v=>v!=null);
    const highest=known.length?known.reduce((a,b)=>a>b?a:b):null;
    const unit=readCell(rate,cell);
    const value=micro(unit);
    const invalid=value==null||value===0n&&['request','variants'].includes(rate.mode);
    const loss=!invalid&&highest!=null&&value<highest;
    const unknown=!lanes.length||known.length!==lanes.length;
    const margin=invalid||unknown||!value?null:Number((value-highest)*10000n/value)/100;
    return {...cell,unitPrice:unit,invalid,loss,unknown,margin,cost:highest==null?null:decimal(highest)};
  });
}
export function adjust(model,rate,mode,percent){
  const match=/^(-?)(0|[1-9]\d{0,3})(?:\.(\d{1,2}))?$/.exec(String(percent));
  if(!match)throw new Error('百分数最多保留两位小数。');
  const basis=BigInt(match[2]+(match[3]||'').padEnd(2,'0'))*(match[1]?-1n:1n);
  if(mode==='margin'&&(basis<0n||basis>9500n))throw new Error('目标毛利率范围为 0% 至 95%。');
  if(mode==='adjust'&&(basis<=-10000n||basis>100000n))throw new Error('调幅需大于 −100% 且不超过 1000%。');
  const output=structuredClone(rate);
  const list=analyse(model,rate);
  if(!list.length)throw new Error('免费模型请在模型编辑器中明确更改计价方式。');
  for(const cell of list){
    if(cell.invalid)throw new Error('请先修正 '+model.name+' 的单价。');
    let next;
    if(mode==='margin'){
      if(cell.unknown)throw new Error(model.name+' 部分采购价格未知或单位不同，无法推算毛利。');
      const d=10000n-basis;
      next=(micro(cell.cost)*10000n+d-1n)/d;
    }else if(mode==='adjust')next=(micro(cell.unitPrice)*(10000n+basis)+5000n)/10000n;
    else throw new Error('无法识别调价方式。');
    if(!next&&micro(cell.unitPrice)>0n)throw new Error(model.name+' 有单价将变为零，请手工核对。');
    setCell(output,cell,decimal(next));
  }
  return output;
}
