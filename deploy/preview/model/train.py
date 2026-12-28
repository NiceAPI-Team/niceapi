"""Train the two heads of NiceMini on this project's Chinese usage examples.
The deployed network contains feature names, single characters and weights only.
Training is optional. The worker does inference directly on the stored int8 model.
"""
import os
os.environ["OPENBLAS_NUM_THREADS"] = "2"
os.environ["OMP_NUM_THREADS"] = "2"
os.environ["MKL_NUM_THREADS"] = "2"
import base64
import json
import re
from pathlib import Path
import numpy as np

root = Path(__file__).parent
entries = [row.split('\t') for row in (root / 'examples.tsv').read_text('utf8').splitlines() if row and not row.startswith('#')]
names, questions, answers = zip(*entries)
answers = [a.replace('\\n', '\n') for a in answers]
rng = np.random.default_rng(42)

def grams(x):
    s = re.sub(r'[^a-z0-9\u3400-\u9fff]', '', x.lower())
    return {s[k:k+n] for n in (1,2,3) for k in range(len(s)+1-n)}

def normal(shape, sd=.085):
    return rng.normal(0,sd,shape).astype(np.float32)

def loss(scores, y):
    z = np.exp(scores - scores.max(1, keepdims=True))
    z /= z.sum(1, keepdims=True)
    z[np.arange(len(y)), y] -= 1.
    return z / len(y)

def adam(mats, lr):
    moment=[np.zeros_like(v) for v in mats]
    scale=[np.zeros_like(v) for v in mats]
    def step(grads,t):
        for a,b,p,g in zip(moment,scale,mats,grads):
            a *= .9
            a += .1*g
            b *= .999
            b += .001*g*g
            p -= (lr*np.sqrt(1-.999**t)/(1-.9**t))*a/(np.sqrt(b)+1e-8)
    return step

def pack(arr):
    scale = float(np.abs(arr).max())/127. or 1.
    raw = (arr / scale).round().clip(-127,127).astype(np.int8)
    return {"s":scale,"data":base64.b64encode(raw.tobytes()).decode()}

def quant(arr):
    m = float(np.abs(arr).max())/127. or 1.
    return np.round(arr/m).clip(-127,127)*m

# A supervised character n-gram encoder with a normalized bag and softmax head.
queries = [(i, s) for i,row in enumerate(questions) for s in row.split('|')]
g = [grams(s) for i,s in queries]
vocab = sorted(set().union(*g))
vid = {s:i for i,s in enumerate(vocab)}
x = np.zeros((len(g), len(vocab)), dtype=np.float32)
for row,parts in zip(x,g):
    for n in parts:
        row[vid[n]]=1
idf = (np.log((len(g)+2)/(x.sum(0)+2))**.7 * np.array([{1:.95,2:1.2,3:1.08}[len(s)] for s in vocab])).astype('float32')
x *= idf
x /= np.maximum(.001,np.linalg.norm(x,axis=1)[:,None])
y = np.array([i for i,s in queries])
clf = np.zeros((len(vocab),len(names)), dtype=np.float32)
opt = adam([clf],.145)
for t in range(1,91):
    z = x @ clf
    opt([x.T@loss(z,y) + .000001*clf], t)
print('encoder:', len(vocab), 'features,', len(names), 'topics,',len(y),'queries, training accuracy',round((np.argmax(x@quant(clf),axis=1)==y).mean(),4), flush=True)

# Conditional neural character decoder. Inputs are topic, the previous two
# characters and a learned position vector. Output is a distribution over chars.
chars = ['',''] + sorted(set(''.join(answers)))
cid = {s:i for i,s in enumerate(chars)}
T,V,H,P = len(names),len(chars),64,max(map(len,answers))+1
data=[]
for i,a in enumerate(answers):
    chars_in = [0,0]+[cid[c] for c in a]+[1]
    for j in range(len(chars_in)-2):
        data.append([i,T+chars_in[j+1],T+V+chars_in[j],T+2*V+j,chars_in[j+2]])
tokens=np.asarray(data)
idx,tgt=tokens[:,:4],tokens[:,4]
emb=normal((T+2*V+P,H),.18)
out=normal((H,V),.13)
b=np.zeros(V,dtype=np.float32)
update=adam([emb,out,b],.055)
for t in range(1,181):
    h=np.tanh(emb[idx].sum(1))
    scores=h@out+b
    delta=loss(scores,tgt)
    if t%10==0:
        q_scores = np.tanh(quant(emb)[idx].sum(1)) @ quant(out)+quant(b)
        errors = int((q_scores.argmax(1)!=tgt).sum())
        margin = q_scores[np.arange(len(tgt)),tgt]
        q_scores[np.arange(len(tgt)),tgt] = -np.inf
        min_gap = float((margin - q_scores.max(1)).min())
        if errors == 0 and min_gap>3.5: break
    back=(delta@out.T)*(1-h*h)
    de=np.zeros_like(emb)
    for j in range(4): np.add.at(de, idx[:,j], back)
    update([de,h.T@delta,delta.sum(0)],t)
assert errors == 0, errors
print('decoder:', t,'steps,',len(tgt),'target chars,', errors,'quantized errors, min margin', round(min_gap,2))
model={'version':1,'labels':names,'features':vocab,'idf':pack(idf),'classifier':pack(clf),'chars':chars,'width':H,'length':P,'embed':pack(emb),'out':pack(out),'bias':pack(b),'parameters':int(sum(p.size for p in (idf,clf,emb,out,b)))}
path=root/'nice-mini.json'
path.write_text(json.dumps(model, ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf8')
print(model["parameters"],'parameters,',path.stat().st_size,'bytes')
