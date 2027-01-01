# Builds compact station-day cases: 24 hourly day-ahead values per model plus the measured snowfall.
import json,os,sys,gzip,glob,numpy as np,datetime as dt,collections
W=sys.argv[1];A,B=W.split("_")
P=json.load(open("/content/points.json"));pix={p["id"]:i for i,p in enumerate(P)}
OFF=dict(UT=-7,CO=-7,WY=-7,ID=-7,MT=-7,NM=-7,AZ=-7,NV=-8,CA=-8,OR=-8,WA=-8,VT=-5,NH=-5,NY=-5,ME=-5)
EVAL={"420072":("alta",17,"UT"),"427846":("park-city",8,"UT"),"US1WYTT0013":("jackson-hole",7,"WY"),"050372":("aspen-snowmass",11,"CO"),"058204":("telluride",8,"CO"),"048758":("palisades-tahoe",6,"CA"),"US1VTOL0001":("jay-peak",7,"VT")}
FIT=json.load(open("/content/devfit.json"))
DEVKEYS={(k[0],k[1]) for k in json.load(open("/content/devkeys.json"))}
Z={}
for m in ["ifs","ifsod","hrrr","nbm","gfs"]:
    f=f"/content/out/{m}_{W}.npz"
    if os.path.exists(f): Z["ifs" if m=="ifsod" else m]=np.load(f)
times=[dt.datetime.fromisoformat(t) for t in Z["gfs"]["times"]];t0=times[0];NT=len(times)
DATA={m:Z[m]["data"] for m in Z};gel={m:Z[m]["gelev"] for m in Z};gel["nbm"]=gel["hrrr"];
if "ifs" in Z: gel["ifs"]=gel["gfs"]
VI=dict(p=0,t=1,rh=2,w=3,wd=4,g=5)
def r2(a,nd=2): return [None if not np.isfinite(x) else round(float(x),nd) for x in a]
def block(m,pi,s,e,elev):
    d=DATA[m][s:e,pi,:].astype("f8").copy()
    d[:,1]+= -0.0065*(elev-float(gel[m][pi])) if np.isfinite(gel[m][pi]) else 0
    d[:,0]=np.maximum(d[:,0],0)
    return d
def om_block(om,key,s,e):
    v=om["hourly"].get(key);return None if v is None else v[s:e]
out=gzip.open(f"/content/cases_{W}.jsonl.gz","wt");n=collections.Counter()
a0=dt.date.fromisoformat(A)
for f in sorted(glob.glob(f"/content/acis/*-{A}.json")):
    state=os.path.basename(f)[:2]
    for s in json.load(open(f))["data"]:
        sids=[x.split()[0] for x in s["meta"]["sids"]];ev=next((x for x in sids if x in EVAL),None)
        pid=("eval:"+EVAL[ev][0]) if ev else "acis:"+sids[0]
        if pid not in pix: continue
        pi=pix[pid];p=P[pi];sid=ev or sids[0];group="eval7" if ev else ("dev80" if sid in FIT else "other")
        om=None
        if group=="dev80":
            fo=f"/content/raw/om-{sid}-{A}.json"
            if os.path.exists(fo): om=json.load(open(fo))
        off=OFF[state] if om is None else round(om["utc_offset_seconds"]/3600)
        if om is not None:
            ot0=dt.datetime.fromisoformat(om["hourly"]["time"][0])-dt.timedelta(hours=off)  # UTC of first om row
        for i,cell in enumerate(s["data"]):
            if i==0: continue
            v,H=cell[0][0],cell[0][1]
            if not (v=="T" or v.replace(".","",1).isdigit()): continue
            if ev: H=EVAL[ev][1]
            elif not (isinstance(H,int) and 1<=H<=23):
                if sid in FIT: H=FIT[sid]
                else: n["no obs hour"]+=1;continue
            d=a0+dt.timedelta(days=i)
            if group=="dev80" and (sid,d.isoformat()) not in DEVKEYS: n["dev not in corpus"]+=1;continue
            e_utc=dt.datetime(d.year,d.month,d.day,H)-dt.timedelta(hours=off);s_utc=e_utc-dt.timedelta(hours=24)
            si=int((s_utc-t0).total_seconds()//3600);ei=si+24
            if si<0 or ei>NT: n["outside"]+=1;continue
            rec=dict(id=sid,group=group,state=state,date=d.isoformat(),obs=0.0 if v=="T" else round(float(v)*2.54,1),lat=p["lat"],lon=p["lon"],elev=p["elev"],startUtc=s_utc.isoformat()+"Z",m={},ge={m:(None if not np.isfinite(gel[m][pi]) else round(float(gel[m][pi]))) for m in Z})
            pc=cell[1][0] if len(cell)>1 else "M";rec["pcpn"]=0.0 if pc=="T" else (round(float(pc)*25.4,1) if pc.replace(".","",1).isdigit() else None)
            for m in Z:
                b=block(m,pi,si,ei,p["elev"])
                if np.isfinite(b[:,0]).sum()<18: continue
                rec["m"][m]={k:r2(b[:,j],1 if k in("rh","w","wd","g") else 2) for k,j in VI.items()}
            if "gfs" in Z:
                g=DATA["gfs"][si:ei,pi,:];rec["t700"]=r2(g[:,6],1);rec["fzl"]=r2(g[:,7],0)
                if "ifs" in rec["m"]: rec["m"]["ifs"]["rh"]=r2(g[:,2],1);rec["m"]["ifs"]["g"]=r2(g[:,5],1)
            if om is not None:
                os_=int((s_utc-ot0).total_seconds()//3600)
                if os_>=0 and os_+24<=len(om["hourly"]["time"]):
                    rec["om"]={k:v[os_:os_+24] for k,v in om["hourly"].items() if k!="time"}
            if not rec["m"] and "om" not in rec: n["no forecast"]+=1;continue
            out.write(json.dumps(rec,separators=(",",":"))+"\n");n[group]+=1
out.close();print(W,dict(n),os.path.getsize(f"/content/cases_{W}.jsonl.gz")//1e6,"MB")
