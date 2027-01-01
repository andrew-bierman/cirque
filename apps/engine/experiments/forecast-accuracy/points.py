# Labels (hand-measured snowfall + liquid, ACIS) and the point list for archive extraction.
import json,urllib.request as U,os,math,re,gzip,sys,time
D=os.path.expanduser("~/.cache/cirque/accuracy")
W=[("2021-11-15","2022-04-10"),("2022-11-15","2023-01-09"),("2024-01-01","2024-04-15"),("2024-11-15","2025-04-10")]
ME=dict(UT=1700,CO=2300,WY=1800,ID=1100,MT=1100,NV=1700,CA=1600,OR=1100,WA=800,NM=2300,AZ=2100,VT=300,NH=350,NY=450,ME=250)
def req(b):
    for t in range(4):
        try:
            r=U.Request("https://data.rcc-acis.org/MultiStnData",json.dumps(b).encode(),{"content-type":"application/json","User-Agent":"weather-check/1.0"});return json.load(U.urlopen(r,timeout=240))
        except Exception as e:
            print("retry",e,flush=True);time.sleep(20)
    raise SystemExit("acis failed")
P={}
for st,me in ME.items():
    for a,b in W:
        f=f"{D}/acis/{st}-{a}.json"
        if not os.path.exists(f):
            json.dump(req(dict(state=st,sdate=a,edate=b,elems=[dict(name="snow",interval="dly",duration="dly",add="t"),dict(name="pcpn",interval="dly",duration="dly",add="t")],meta="name,elev,ll,sids")),open(f,"w"));print("got",st,a,flush=True);time.sleep(2)
        for s in json.load(open(f))["data"]:
            m=s["meta"]
            if not m.get("elev") or not m.get("ll") or m["elev"]*.3048<me: continue
            v=[x[0][0] for x in s["data"]];ok=sum(1 for x in v if x=="T" or x.replace('.','',1).isdigit())
            if ok<.7*len(v): continue
            sid=m["sids"][0].split()[0]
            e=P.setdefault("acis:"+sid,dict(id="acis:"+sid,name=m["name"],state=st,lat=m["ll"][1],lon=m["ll"][0],elev=round(m["elev"]*.3048),w=[]))
            e["w"].append(a)
# committed eval resort stations (their case coordinates/elevations)
R=os.path.expanduser("~/Code/cirque.worktrees/forecast-accuracy")
seen={}
for d in json.load(gzip.open(R+"/packages/weather-core/evals/powder-days/cases.json.gz")):
    seen[d["resort"]]=dict(id="eval:"+d["resort"],name=d["station"],lat=d["latitude"],lon=d["longitude"],elev=d["elevationM"])
P.update({v["id"]:v for v in seen.values()})
# US resorts in the catalog, mid band
t=open(R+"/packages/contracts/src/resorts-catalog.ts").read()
n=0
for blk in re.split(r"\n  \{\n",t)[1:]:
    g=lambda k:re.search(k+r':\s*"?([^",\n]+)"?',blk)
    if not g("country") or g("country").group(1)!="US": continue
    mid=re.search(r"mid:\s*\{[^}]*?elevationM:\s*([\d.]+)",blk,re.S)
    if not (g("slug") and g("latitude") and g("longitude") and mid): continue
    P["resort:"+g("slug").group(1)]=dict(id="resort:"+g("slug").group(1),lat=float(g("latitude").group(1)),lon=float(g("longitude").group(1)),elev=float(mid.group(1)));n+=1
L=list(P.values());json.dump(L,open(D+"/points.json","w"))
print("points",len(L),"acis",sum(p["id"].startswith("acis") for p in L),"resorts",n,"eval",len(seen))
import collections;print(collections.Counter(a for p in L for a in p.get("w",[])))
