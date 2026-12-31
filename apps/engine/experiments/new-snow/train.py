import json,os,sys,numpy as np,torch,torch.nn as nn
torch.set_num_threads(3);D=os.path.dirname(os.path.abspath(__file__))
R=json.load(open(D+"/corpus.json"));T=[r for r in R if r["set"]=="train"]
class M(nn.Module):
    def __init__(s,p=0.1):
        super().__init__();s.net=nn.Sequential(nn.Linear(14,128),nn.LayerNorm(128),nn.GELU(),nn.Dropout(p),nn.Linear(128,64),nn.LayerNorm(64),nn.GELU(),nn.Dropout(p),nn.Linear(64,32),nn.LayerNorm(32),nn.GELU(),nn.Linear(32,3))
    def forward(s,x):
        h=nn.functional.softplus(s.net(x));return torch.cumsum(h,1)
def pin(p,y,w):
    q=torch.tensor([.1,.5,.9]);e=y[:,None]-p;return (torch.maximum(q*e,(q-1)*e).mean(1)*w).mean()
def arr(S):
    S=[r for r in S if r["x"] is not None and r["sf"]>.3]
    x=np.array([r["x"] for r in S],np.float32);sf=np.array([r["sf"] for r in S]);y=np.array([r["obs"] for r in S])/sf
    srv=np.array([r["srv"] for r in S])/sf[:,None];ph=np.array([[r["pp"][0],r["phys"],r["pp"][1]] for r in S])/sf[:,None]
    return S,x,y.astype(np.float32),srv.astype(np.float32),ph.astype(np.float32)
def fit(S,seed,lam=.3,pre=15,ep=40,lr=1.5e-3,wd=.02,anchor=.15,drop=.1):
    torch.manual_seed(seed);rng=np.random.default_rng(seed);_,x,y,srv,ph=arr(S);mu=x.mean(0);sd=x.std(0);sd[sd<1e-6]=1
    X=torch.tensor((x-mu)/sd);Y=torch.tensor(y);C=torch.tensor(srv);m=M(drop);ema={k:v.clone() for k,v in m.state_dict().items()}
    n=len(Y);B=256;tot=(pre+ep)*(n//B+1);op=torch.optim.AdamW(m.parameters(),lr=lr,weight_decay=wd);sch=torch.optim.lr_scheduler.OneCycleLR(op,lr,total_steps=tot+1);hub=nn.HuberLoss(reduction="none",delta=20.)
    for e in range(pre+ep):
        for i in np.array_split(rng.permutation(n),n//B+1):
            xb=X[i];p=m(xb+.03*torch.randn_like(xb));t=C[i]
            if e<pre: l=nn.functional.smooth_l1_loss(p,t)
            else: l=pin(p,Y[i],1.)+lam*hub(p[:,1],Y[i]).mean()/20+anchor*nn.functional.smooth_l1_loss(p,t)
            op.zero_grad();l.backward();nn.utils.clip_grad_norm_(m.parameters(),1.);op.step();sch.step()
            for k,v in m.state_dict().items(): ema[k].mul_(.995).add_(v,alpha=.005)
    m.load_state_dict(ema);m.eval();return m,mu,sd
def serve(S,q):  # production blend: physics below 2 mm, trained above 10 mm
    pr=np.array([r["x"][1] for r in S]);w=np.clip((pr-2)/8,0,1);sf=np.array([r["sf"] for r in S]);ph=np.array([[r["pp"][0],r["phys"],r["pp"][1]] for r in S])
    return ph+(q*sf[:,None]-ph)*w[:,None]
def met(q,S):
    y=np.array([r["obs"] for r in S]);e=q[:,1]-y;Q=np.array([.1,.5,.9]);d=y[:,None]-q;pb=np.maximum(Q*d,(Q-1)*d).mean();b=y>=15;f=q[:,1]>=15
    return dict(mae=round(abs(e).mean(),3),bias=round(e.mean(),2),pin=round(pb,3),mae15=round(abs(e[b]).mean(),2),share15=round(q[b,1].mean()/y[b].mean(),2),fbig=round(q[f,1].mean()/y[f].mean(),2) if f.any() else None,nf=int(f.sum()),n15=int(b.sum()),lo=round((y<q[:,0]).mean(),3),hi=round((y>q[:,2]).mean(),3))
def export(m,mu,sd):
    L=[l for l in m.net if isinstance(l,nn.Linear)];N=[l for l in m.net if isinstance(l,nn.LayerNorm)];r=lambda t:np.round(t.detach().numpy(),6).tolist();out=[]
    for i,l in enumerate(L):
        d=dict(weight=r(l.weight),bias=r(l.bias))
        if i<len(N): d.update(lnWeight=r(N[i].weight),lnBias=r(N[i].bias))
        out.append(d)
    return dict(inputMean=np.round(mu,6).tolist(),inputStd=np.round(sd,6).tolist(),conformalOffsetCm=0.0,layers=out)
V={"base":{},"huber1":dict(lam=1.),"huber2":dict(lam=2.),"huber4":dict(lam=4.),"noanchor":dict(anchor=0.,lam=1.),"anchor.5":dict(anchor=.5,lam=1.),"wd.1":dict(wd=.1,lam=1.,drop=.2),"short":dict(ep=15,lam=1.)}
if __name__=="__main__" and sys.argv[1]=="cv":
    st=sorted({r["st"] for r in T});rng=np.random.default_rng(0);rng.shuffle(st);F=[set(st[i::4]) for i in range(4)]
    print("train rows",len(T),"stations",len(st))
    A=[r for r in T if r["x"] is not None and r["sf"]>.3];q=np.array([r["srv"] for r in A]);print("LIVE   ",met(q,A));print("physics",met(np.array([[r["pp"][0],r["phys"],r["pp"][1]] for r in A]),A))
    for n,k in V.items():
        qs=[];Ss=[]
        for f in F:
            m,mu,sd=fit([r for r in T if r["st"] not in f],1,**k);S,x,*_=arr([r for r in T if r["st"] in f])
            with torch.no_grad(): p=m(torch.tensor((x-mu)/sd)).numpy()
            qs.append(serve(S,p));Ss+=S
        print(f"{n:9}",met(np.vstack(qs),Ss),flush=True)
