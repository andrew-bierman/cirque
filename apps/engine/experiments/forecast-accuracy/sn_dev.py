# SNOTEL liquid-precipitation analysis. Development winters only unless WINDOWS is set.
import os,sys,numpy as np,pandas as pd
from scipy.optimize import nnls,minimize
d=pd.read_pickle("/content/sn/sn_days.pkl")
W=os.environ.get("WINDOWS","2024-01-01_2024-04-15,2024-11-15_2025-04-10").split(",")
d=d[d.w.isin(W)].copy();M=[m for m in ["ifs","hrrr","nbm","gfs"] if "q_"+m in d]
d["obs"]=d.dprec.clip(lower=0);d=d[d.obs.notna()&(d.obs<250)]
d=d.dropna(subset=["q_"+m for m in M]);d=d[d.t_hrrr<1.0]  # cold days
for m in M: d["gap_"+m]=(d.elev-d["ge_"+("hrrr" if m=="nbm" else "gfs" if m=="ifs" else m)])/1000
print("windows",W,"station-days",len(d),"stations",d.id.nunique(),"mean obs",d.obs.mean().round(2),"days>=12.7mm",(d.obs>=12.7).sum())
print("pillow vs gauge on these days: mean dwteq",d.dwteq.clip(lower=0).mean().round(2),"mean dprec",d.obs.mean().round(2))
def sc(name,f,dd=d):
    o=dd.obs.values;f=np.asarray(f);b=o>=12.7
    print(f"  {name:26s} ratio fc/obs {f.sum()/o.sum():.2f} corr {np.corrcoef(f,o)[0,1]:.3f} MAE {np.abs(f-o).mean():.3f} MAE>=12.7mm {np.abs(f-o)[b].mean():.2f} capture {f[b].sum()/o[b].sum():.2f} bigcalls {f[f>=12.7].sum()/max(o[f>=12.7].sum(),1):.2f}")
print("raw models");[sc(m,d["q_"+m]) for m in M]
print("gap (station minus model terrain, km) quartiles:",{m:d["gap_"+m].quantile([.1,.5,.9]).round(2).tolist() for m in M})
print("obs/fc by gap bin")
for m in M:
    g=pd.cut(d["gap_"+m],[-3,-.5,-.2,0,.2,.4,.7,1,3]);t=d.groupby(g,observed=True).agg(n=("obs","size"),o=("obs","sum"),f=("q_"+m,"sum"));print(" ",m,(t.o/t.f).round(2).to_dict(),"n",t.n.tolist())
# fit obs ~ fc*exp(a+b*gap) per model, least squares on sqrt scale, station-grouped 5-fold to check stability
st=d.id.values;u=np.unique(st);rng=np.random.default_rng(1);fm=dict(zip(u,rng.integers(0,5,len(u))));fold=np.array([fm[s] for s in st])
fit={}
for m in M:
    f=d["q_"+m].values;o=d.obs.values;g=d["gap_"+m].clip(-1,1.5).values
    def loss(p,mask): return np.mean((np.sqrt(o[mask])-np.sqrt(f[mask]*np.exp(p[0]+p[1]*g[mask])))**2)
    ps=[minimize(loss,[0,0],args=(fold!=k,),method="Nelder-Mead").x for k in range(5)];pa=minimize(loss,[0,0],args=(np.ones(len(d),bool),),method="Nelder-Mead").x
    fit[m]=pa;print(f"  fit {m}: a={pa[0]:+.3f} b={pa[1]:+.3f}/km  folds b:",np.round([p[1] for p in ps],3))
    cv=np.zeros(len(d))
    for k in range(5): cv[fold==k]=f[fold==k]*np.exp(ps[k][0]+ps[k][1]*g[fold==k])
    d["c_"+m]=cv;d["s_"+m]=np.zeros(len(d))
    for k in range(5): d.loc[fold==k,"s_"+m]=f[fold==k]*np.exp(minimize(lambda p,mask=(fold!=k): np.mean((np.sqrt(o[mask])-np.sqrt(f[mask]*np.exp(p[0])))**2),[0],method="Nelder-Mead").x[0])
print("gap-corrected (cross-validated by station)");[sc(m+" scale only",d["s_"+m]) for m in M];[sc(m+" scale+gap",d["c_"+m]) for m in M]
def blends(prefix,label):
    X=d[[prefix+m for m in M]].values;o=d.obs.values
    cur=dict(ifs=.1659,hrrr=.2027+.1286,nbm=.2075,gfs=0.0);w0=np.array([cur[m] for m in M]);sc(label+" current weights",X@w0/w0.sum())
    sc(label+" equal",X.mean(1))
    pred=np.zeros(len(d));ws=[]
    for k in range(5):
        w,_=nnls(X[fold!=k],o[fold!=k]);ws.append(w);pred[fold==k]=X[fold==k]@w
    sc(label+" nnls cv",pred);print("     nnls weights",dict(zip(M,np.round(np.mean(ws,0),2))),"sum",np.round(np.mean(ws,0).sum(),2))
blends("q_","raw");blends("c_","gapcorr")
# high sites only (like resorts)
hi=d[d.elev>=2400];print("sites >=2400 m:",len(hi));[sc(m,hi["q_"+m],hi) for m in M];[sc(m+" gapcorr",hi["c_"+m],hi) for m in M]
import json;json.dump({m:fit[m].tolist() for m in M},open("/content/sn/fit.json","w"))
