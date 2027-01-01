import sys,dist
from dist import *
E=[8.,20.,40.,65.]
def conf(q,y,z,a=.2):
    lo=[];hi=[];b=np.digitize(z,E)
    for i in range(5):
        k=b==i
        if k.sum()<60:lo.append(lo[-1]);hi.append(hi[-1]);continue
        lo.append(float(max(0,np.quantile(q[k,0]-y[k],1-a/2))));hi.append(float(max(0,np.quantile(y[k]-q[k,2],1-a/2))))
    return lo,hi
def app(q,z,c):
    b=np.digitize(z,E);q=q.copy();q[:,0]=np.maximum(0,q[:,0]-np.array(c[0])[b]);q[:,0]=np.where(q[:,0]<1.5,0,q[:,0]);q[:,2]+=np.array(c[1])[b];return q
if __name__=="__main__":
    base=dist.P
    for name,obj in {"huber15":dict(objective="huber",alpha=15.),"huber30":dict(objective="huber",alpha=30.),"mse":dict(objective="regression")}.items():
        def P2(a,s,obj=obj):
            p=base(a,s)
            if a==.5:p.pop("alpha");p.update(obj)
            return p
        dist.P=P2
        st=sorted({r["st"] for r in T});np.random.default_rng(0).shuffle(st);qs=[];Y=[];Z=[];SS=[];F=[]
        for i in range(4):
            f=set(st[i::4]);m,mu,sd,t=dist.distill([r for r in T if r["st"] not in f],1);S,x,y,*_=arr([r for r in T if r["st"] in f])
            with torch.no_grad():qs.append(m(torch.tensor(((x-mu)/sd).astype(np.float32))).numpy())
            Y.append(y);Z.append(x[:,2]);SS+=S;F+=[i]*len(S)
        q=np.vstack(qs);Y=np.concatenate(Y);Z=np.concatenate(Z);F=np.array(F);o=np.zeros_like(q)
        for i in range(4):o[F==i]=app(q[F==i],Z[F==i],conf(q[F!=i],Y[F!=i],Z[F!=i]))
        r=met(serve(SS,o),SS);b10=np.array([r["obs"]>=10 for r in SS]);ob=np.array([r["obs"] for r in SS]);l=np.array([r["srv"] for r in SS]);s=serve(SS,o)
        print(name,r,"cover",round(1-r["lo"]-r["hi"],3),"| >=10cm mae",round(abs(s[b10,1]-ob[b10]).mean(),2),"share",round(s[b10,1].sum()/ob[b10].sum(),3),"LIVE",round(abs(l[b10,1]-ob[b10]).mean(),2),round(l[b10,1].sum()/ob[b10].sum(),3),flush=True)
        json.dump(conf(q,Y,Z),open(f"conf-{name}.json","w"))
