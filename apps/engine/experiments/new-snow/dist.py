import sys
from train import *
import lightgbm as lgb
def P(a,seed): 
    p=dict(objective="quantile",alpha=a,num_leaves=8,min_data_in_leaf=60,learning_rate=.03,feature_fraction=.7,bagging_fraction=.7,bagging_freq=1,num_threads=3,verbose=-1,seed=seed)
    if a==.5:p.update(objective="huber",alpha=15.)
    return p
def teacher(x,y,n=4):
    B=[[lgb.train(P(a,s),lgb.Dataset(x,y),250) for s in range(n)] for a in(.1,.5,.9)]
    return lambda z:np.sort(np.maximum(np.stack([np.mean([b.predict(z) for b in bb],0) for bb in B],1),0),1).astype(np.float32)
def aug(x,rng,k):
    o=[x]
    for _ in range(k):
        i=rng.permutation(len(x));l=rng.beta(.4,.4,len(x))[:,None];z=l*x+(1-l)*x[i];f=np.exp(rng.normal(0,.15,len(x)))[:,None];z[:,:4]*=f;z[:,4:6]+=rng.normal(0,.7,(len(x),1));o.append(z)
    return np.vstack(o).astype(np.float32)
def distill(S,seed,lab=.0,ep=40,k=8,lr=2e-3):
    torch.manual_seed(seed);rng=np.random.default_rng(seed);_,x,y,*_r=arr(S);t=teacher(x,y);Z=aug(x,rng,k);Y=t(Z);mu=x.mean(0);sd=x.std(0);sd[sd<1e-6]=1
    X=torch.tensor(((Z-mu)/sd).astype(np.float32));Y=torch.tensor(Y);m=M(0.);n=len(X);B=512;st=n//B+1;op=torch.optim.AdamW(m.parameters(),lr=lr,weight_decay=1e-3);sch=torch.optim.lr_scheduler.OneCycleLR(op,lr,total_steps=ep*st+1)
    for e in range(ep):
        for i in np.array_split(rng.permutation(n),st):
            l=nn.functional.smooth_l1_loss(m(X[i]),Y[i]);op.zero_grad();l.backward();op.step();sch.step()
    m.eval();return m,mu,sd,t
def cv(T,seed=1):
    st=sorted({r["st"] for r in T});np.random.default_rng(0).shuffle(st);a=[];b=[];SS=[]
    for i in range(4):
        f=set(st[i::4]);m,mu,sd,t=distill([r for r in T if r["st"] not in f],seed);S,x,*_=arr([r for r in T if r["st"] in f])
        with torch.no_grad():a.append(serve(S,m(torch.tensor(((x-mu)/sd).astype(np.float32))).numpy()))
        b.append(serve(S,t(x)));SS+=S
    return SS,np.vstack(a),np.vstack(b)
if __name__=="__main__":
    S,a,b=cv(T);l=np.array([r["srv"] for r in S]);print("rows",len(S),"stations",len({r["st"] for r in S}));print("LIVE   ",met(l,S));print("teacher",met(b,S));print("student",met(a,S))
    east={"VT","NH","NY","ME"}
    for n,k in(("east",[r["state"] in east for r in S]),("west",[r["state"] not in east for r in S])):
        k=np.array(k);s=[r for r,z in zip(S,k) if z];print(n,"LIVE",met(l[k],s));print(n,"student",met(a[k],s))
