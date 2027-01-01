import dist
from dist2 import *
base=dist.P
def P2(a,s):
    p=base(a,s)
    if a==.5:p.pop("alpha");p.update(objective="regression")
    return p
dist.P=P2
def serve2(S,q,lo,hi):
    pr=np.array([r["x"][1] for r in S]);w=np.clip((pr-lo)/(hi-lo),0,1)[:,None];sf=np.array([r["sf"] for r in S])[:,None];ph=np.array([[r["pp"][0],r["phys"],r["pp"][1]] for r in S]);return ph+(q*sf-ph)*w
def folds(T,seed=1):
    st=sorted({r["st"] for r in T});np.random.default_rng(0).shuffle(st);qs=[];Y=[];Z=[];SS=[];F=[]
    for i in range(4):
        f=set(st[i::4]);m,mu,sd,t=dist.distill([r for r in T if r["st"] not in f],seed);S,x,y,*_=arr([r for r in T if r["st"] in f])
        with torch.no_grad():qs.append(m(torch.tensor(((x-mu)/sd).astype(np.float32))).numpy())
        Y.append(y);Z.append(x[:,2]);SS+=S;F+=[i]*len(S)
    return np.vstack(qs),np.concatenate(Y),np.concatenate(Z),SS,np.array(F)
if __name__=="__main__":
    q,Y,Z,SS,F=folds(T);o=np.zeros_like(q)
    for i in range(4):o[F==i]=app(q[F==i],Z[F==i],conf(q[F!=i],Y[F!=i],Z[F!=i]))
    ob=np.array([r["obs"] for r in SS]);l=np.array([r["srv"] for r in SS]);dry=ob==0
    for n,s in [("LIVE",l)]+[(f"blend {a}-{b}",serve2(SS,o,a,b)) for a,b in((2,10),(2,5),(1,3),(.5,2))]:
        k=l[:,1]>=1;r=met(s,SS);print(n,r,"cover fc>=1cm",round(((ob>=s[:,0])&(ob<=s[:,2]))[k].mean(),3),"n",k.sum(),"dry mean",round(s[dry,1].mean(),2),"dry max",round(s[dry,1].max(),1),flush=True)
