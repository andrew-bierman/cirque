import json,urllib.request as U,os,re,gzip
D=os.path.expanduser("~/.cache/cirque/accuracy")
ME=dict(UT=1700,CO=2300,WY=1800,ID=1100,MT=1100,NV=1700,CA=1600,OR=1100,WA=800,NM=2300,AZ=2100,VT=300,NH=350,NY=450,ME=250)
P={}
for st,me in ME.items():
    r=U.Request("https://data.rcc-acis.org/StnMeta",json.dumps(dict(state=st,elems="snow",sdate="2021-11-15",edate="2025-04-10",meta="name,elev,ll,sids,valid_daterange")).encode(),{"content-type":"application/json","User-Agent":"weather-check/1.0"})
    for m in json.load(U.urlopen(r,timeout=240))["meta"]:
        if not m.get("elev") or not m.get("ll") or m["elev"]*.3048<me: continue
        vr=m.get("valid_daterange",[[]])[0]
        if not vr or vr[1]<"2021-11-15": continue
        sid=m["sids"][0].split()[0]
        P["acis:"+sid]=dict(id="acis:"+sid,name=m["name"],state=st,lat=m["ll"][1],lon=m["ll"][0],elev=round(m["elev"]*.3048))
    print(st,len(P),flush=True)
na=len(P)
R=os.path.expanduser("~/Code/cirque.worktrees/forecast-accuracy")
for d in json.load(gzip.open(R+"/packages/weather-core/evals/powder-days/cases.json.gz")):
    P["eval:"+d["resort"]]=dict(id="eval:"+d["resort"],name=d["station"],lat=d["latitude"],lon=d["longitude"],elev=d["elevationM"])
t=open(R+"/packages/contracts/src/resorts-catalog.ts").read();n=0
for blk in re.split(r"\n  \{\n",t)[1:]:
    g=lambda k:re.search(k+r':\s*"?([^",\n]+)"?',blk)
    if not g("country") or g("country").group(1)!="US": continue
    mid=re.search(r"mid:\s*\{[^}]*?elevationM:\s*([\d.]+)",blk,re.S)
    if not (g("slug") and g("latitude") and g("longitude") and mid): continue
    P["resort:"+g("slug").group(1)]=dict(id="resort:"+g("slug").group(1),lat=float(g("latitude").group(1)),lon=float(g("longitude").group(1)),elev=float(mid.group(1)));n+=1
# the 80 development stations must be present
for s in json.load(open(os.path.expanduser("~/.cache/cirque/new-snow/stations.json"))):
    P.setdefault("acis:"+s["sid"],dict(id="acis:"+s["sid"],name=s["name"],state=s["state"],lat=s["ll"][1],lon=s["ll"][0],elev=s["elev"]))
L=list(P.values());json.dump(L,open(D+"/points.json","w"));print("points",len(L),"acis",na,"resorts",n)
