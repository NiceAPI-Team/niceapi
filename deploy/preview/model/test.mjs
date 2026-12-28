import {encode,complete} from './infer.mjs'
import {readFileSync} from 'node:fs'
import {strict as assert} from 'node:assert'
const rows=readFileSync(new URL('examples.tsv', import.meta.url),'utf8').trim().split(/\r?\n/).filter(s=>!s.startsWith('#')).map(l=>l.split('\t'))
const ask=(content,max_tokens=256)=>complete({max_tokens,messages:[{role:'user',content}]})
let missed=0
for(const [topic,qs,a] of rows){
 const q=qs.split('|')[0]
 const result=ask(q)
 assert.equal(result.text,a.replaceAll('\\n','\n'),topic)
 for(const s of qs.split('|')) if(encode(s).name!==topic)missed++
}
console.log(rows.length,'decoder paths verified, missed after confidence checks',missed)
assert.equal(ask('12×3等于多少？').text,'12 × 3 = 36。')
assert.equal(ask('你好',4).stop,'length')
for(const q of ['您好呀','你好，你叫什么？','能给我介绍一下这个平台吗？','哪里可以看到我的调用用量？','我想开一把新的 API Key','你们是怎么进行智能路由的？','怎么按首字延迟挑选最快的上游接口？','用户怎么查看自己的消费','如果我忘记保存Key，怎么办？','在这里调用模型怎么算钱？','你能帮我写一首诗吗','什么是人工智能','我是谁？','巴黎是哪个国家的首都','怎么切换账号','讲讲量子物理','你真棒','这次用了多少个 token？','你们的logo什么颜色','hello!','今天天气好不好','哈哈哈哈','账号能不能邀请新成员']){
 const e=encode(q)
 console.log(q, e.name, e.top.toFixed(1),e.margin.toFixed(1),e.coverage.toFixed(1))
}
