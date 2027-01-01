"""Scores the served forecast (main) against the candidate (this branch) on station-days run through both.
usage: score.py NAME=main.jsonl.gz,cand.jsonl.gz [NAME=...]   The bars are in README.md and were posted on #915 first."""
import sys,gzip,json,numpy as np
def load(f):
    out={}
    for l in gzip.open(f,"rt"):
        r=json.loads(l)
        if r.get("live") and r.get("phys"): out[(r["id"],r["date"])]=r
    return out
rs=np.random.RandomState(20261231)
def boot(ids,x,n=1000):
    u,inv=np.unique(ids,return_inverse=True);S=np.bincount(inv,weights=x);N=np.bincount(inv);k=len(u);o=[]
    for _ in range(n):
        i=rs.randint(0,k,k);o.append(S[i].sum()/N[i].sum())
    return x.mean(),np.percentile(o,2.5),np.percentile(o,97.5)
def pb(o,lo,mid,hi):
    f=lambda f,t:np.maximum(t*(o-f),(t-1)*(o-f));return f(lo,.1)+f(mid,.5)+f(hi,.9)
def widen(lo,m,hi):
    share=np.clip((m-4)/12,0,1)*.3;ok=m>0.05
    return np.where(ok,np.minimum(lo,np.round(m*share+1e-9,1)),lo),np.where(ok,np.maximum(hi,np.round(m+2.4*np.sqrt(m),1)),hi)
def report(name,ids,o,S,C,grp=None):
    b=o>=15;print(f"== {name}: station-days {len(o)} stations {len(set(ids))} days with 15 cm+ measured {b.sum()}")
    for nm,(lo,m,hi) in [("served",S),("candidate",C),("served + range rule",(*widen(S[0],S[1],S[2])[:1],S[1],widen(S[0],S[1],S[2])[1]))]:
        f=m>=1;ins=(o>=lo)&(o<=hi)
        print(f"  {nm:20s} miss {np.abs(m-o).mean():.3f} cm | 15cm+ days miss {np.abs(m-o)[b].mean():.2f} cm, share of that snow forecast {m[b].sum()/o[b].sum():.2f} | corr {np.corrcoef(m,o)[0,1]:.3f} | range held (fc>=1cm, n={f.sum()}) {ins[f].mean():.3f}, fc>=15 {ins[m>=15].mean():.3f}, below low {np.mean(o[f]<lo[f]):.3f}, above high {np.mean(o[f]>hi[f]):.3f} | range score {pb(o,lo,m,hi).mean():.4f}")
    d=boot(ids,np.abs(C[1]-o)-np.abs(S[1]-o));print(f"  miss, candidate minus served: {d[0]:+.4f} cm, 95% {d[1]:+.4f} to {d[2]:+.4f}")
    d=boot(ids[b],(np.abs(C[1]-o)-np.abs(S[1]-o))[b]);print(f"  15cm+ days miss, candidate minus served: {d[0]:+.3f} cm, 95% {d[1]:+.3f} to {d[2]:+.3f}")
    d=boot(ids,pb(o,*C)-pb(o,*S));print(f"  range score, candidate minus served: {d[0]:+.4f}, 95% {d[1]:+.4f} to {d[2]:+.4f}")
    w=widen(*S);d=boot(ids,pb(o,w[0],S[1],w[1])-pb(o,*S));print(f"  range score, served + range rule minus served: {d[0]:+.4f}, 95% {d[1]:+.4f} to {d[2]:+.4f}")
allp=[]
for a in sys.argv[1:]:
    name,fs=a.split("=");fm,fc=fs.split(",");M=load(fm);C=load(fc);keys=sorted(set(M)&set(C))
    ids=np.array([k[0] for k in keys]);o=np.array([M[k]["obs"] for k in keys],float);grp=np.array([M[k]["group"] for k in keys])
    S=tuple(np.array([M[k]["live"][i] for k in keys],float) for i in range(3));Cc=tuple(np.array([C[k]["phys"][i] for k in keys],float) for i in range(3))
    print(f"[{name}] rows main {len(M)} cand {len(C)} joined {len(keys)}; candidate live==phys on {np.mean([C[k]['live'][1]==C[k]['phys'][1] for k in keys]):.3f}")
    report(name,ids,o,S,Cc)
    m=grp=="eval7"
    if m.sum()>50: report(name+" / 7 resort stations (not a bar)",ids[m],o[m],tuple(x[m] for x in S),tuple(x[m] for x in Cc))
    allp.append((ids,o,S,Cc))
if len(allp)>1:
    ids=np.concatenate([p[0] for p in allp]);o=np.concatenate([p[1] for p in allp])
    report("pooled",ids,o,tuple(np.concatenate([p[2][i] for p in allp]) for i in range(3)),tuple(np.concatenate([p[3][i] for p in allp]) for i in range(3)))
