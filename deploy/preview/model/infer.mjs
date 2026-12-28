import model from './nice-mini.json' with {type:'json'}
export const id='nice-mini-zh'
export const limits={input:4096,output:256}
const compact = (text) => text.toLowerCase().normalize('NFKC').replace(/[^a-z0-9\u3400-\u9fff]/g,'')
const unpack = ({s,data}) => {
 const packed=atob(data)
 return Float32Array.from(packed,c=>((c.charCodeAt(0)<<24)>>24)*s)
}
let weights
function network(){
 if(!weights) weights={
  index:new Map(model.features.map((v,i)=>[v,i])),
  idf:unpack(model.idf), clf:unpack(model.classifier), embed:unpack(model.embed), out:unpack(model.out), bias:unpack(model.bias)
 }
 return weights
}
export function encode(prompt){
 const {index,idf,clf}=network(),N=model.labels.length, s=compact(prompt).slice(0,280)
 const bag=new Set(), score=new Float32Array(N)
 let matched=0,sq=0
 for(let p=0;p<s.length;p++)for(let n=1;n<=3&&p+n<=s.length;n++){
   const idx=index.get(s.slice(p,p+n)); if(idx==null) continue
   if(n===1) matched++
   bag.add(idx)
 }
 for(const i of bag){
   const w=idf[i]; sq+=w*w
   for(let j=0;j<N;j++) score[j]+=w*clf[i*N+j]
 }
 const best=Math.max(...score), tag=score.indexOf(best), top=best/Math.sqrt(sq||1)
 score[tag]=-Infinity
 const margin=(best-Math.max(...score))/Math.sqrt(sq||1)
 const unknown=!s||matched/s.length<.45||margin<.36||top<1.1
 const topic=unknown ? model.labels.indexOf('fallback') : tag
 return {topic,name:model.labels[topic],top,margin,coverage:matched/(s.length||1)}
}
// A tiny calculator handles unambiguous binary expressions without evaluating code.
function arithmetic(prompt){
 const m=prompt.normalize('NFKC').replace(/\s/g,'').match(/^(?:请|问|计算|帮我|算一下|算算|你知道|算一算|你会算)*(?<a>-?\d{1,7}(?:\.\d{1,5})?)(?<op>[+\-*/×÷]|乘以|除以|加上?|减去?|乘|除)(?<b>-?\d{1,7}(?:\.\d{1,5})?)(?:=|等于|是|多少|几|什么|吗|[?。!])*$/)
 if (!m) return null
 const {a,op,b}=m.groups, x=Number(a), y=Number(b)
 const o=({加:'+',加上:'+',减:'-',减去:'-',乘:'×',乘以:'×','*':'×',除:'÷',除以:'÷','/':'÷'})[op]||op
 if(o==='÷' && !y) return '除数不能为零。'
 const z=({'+':x+y,'-':x-y,'×':x*y,'÷':x/y})[o]
 return a+' '+o+' '+b+' = '+Number(z.toPrecision(15))+'。'
}
export function* generate(messages,temperature=0){
 const prompt=messages.at(-1)?.content||''
 const math=arithmetic(prompt)
 if(math) {yield* math; return}
 const prior=messages.slice(0,-1).findLast(m=>m.role==='user')
 const next=prior&&/^(再说一遍|你再说一次|上一句|再来一次|重复一下)[。？]?$/u.test(prompt)
 if(next){yield* generate(messages.slice(0,messages.lastIndexOf(prior)+1),temperature);return}
 const {topic}=encode(prompt)
 const T=model.labels.length,V=model.chars.length,H=model.width
 const {embed,out,bias}=network()
 let a=0,b=0
 const scores = new Float32Array(V)
 for(let p=0;p<model.length;p++){
   scores.set(bias)
   const c=topic*H,u=(T+a)*H,v=(T+V+b)*H,k=(T+2*V+p)*H
   for(let i=0;i<H;i++){
     const h=Math.tanh(embed[c+i]+embed[u+i]+embed[v+i]+embed[k+i]),off=i*V
     for(let j=1;j<V;j++) scores[j]+=h*out[off+j]
   }
   let max=-Infinity,best=1
   for(let j=1;j<V;j++){
     if(scores[j]>max){max=scores[j];best=j}
   }
   // Limit sampling to the confident part of this small model's distribution.
   if(temperature>0){
     let total=0
     for(let j=1;j<V;j++){scores[j]=scores[j]<max-3?0:Math.exp((scores[j]-max)/temperature);total+=scores[j]}
     let dice=Math.random()*total
     for(let j=1;j<V;j++)if((dice-=scores[j])<0){best=j;break}
   }
   if(best===1) return
   b=a; a=best
   yield model.chars[best]
 }
}
export function complete(req) {
 const start=Date.now(), cap=req.max_completion_tokens??req.max_tokens??limits.output
 let text='',ttft=0,stop='stop',n=0
 for(const char of generate(req.messages,req.temperature??0)){
   if(n>=cap){stop='length';break}
   if(!n) ttft=Math.max(0,Date.now()-start)
   text+=char; n++
 }
 const input=req.messages.reduce((acc,m)=>acc+Array.from(m.content).length,0)
 return {text,stop,ttft,usage:{prompt_tokens:input,completion_tokens:n,total_tokens:input+n}}
}
