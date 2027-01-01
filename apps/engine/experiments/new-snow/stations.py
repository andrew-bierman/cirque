import json,urllib.request as U,os,math
D=os.path.dirname(os.path.abspath(__file__))
EVAL={'420072','427846','US1WYTT0013','050372','058204','048758','US1VTOL0001'}
W=[("2024-01-01","2024-04-15"),("2024-11-15","2025-04-10"),("2025-11-15","2026-04-10")]
ME=dict(UT=1700,CO=2300,WY=1800,ID=1100,MT=1100,NV=1700,CA=1600,OR=1100,WA=800,NM=2300,AZ=2100,VT=300,NH=350,NY=450,ME=250)
def req(b):
    r=U.Request("https://data.rcc-acis.org/MultiStnData",json.dumps(b).encode(),{"content-type":"application/json","User-Agent":"weather-check/1.0"});return json.load(U.urlopen(r,timeout=180))
S={}
for st,me in ME.items():
    for a,b in W:
        f=f"{D}/raw/acis-{st}-{a}.json"
        if not os.path.exists(f):
            json.dump(req(dict(state=st,sdate=a,edate=b,elems=[dict(name="snow",interval="dly",duration="dly",add="t")],meta="name,elev,ll,sids")),open(f,"w"))
        for s in json.load(open(f))["data"]:
            m=s["meta"]
            if not m.get("elev") or m["elev"]*.3048<me: continue
            sid=m["sids"][0].split()[0]
            if any(x.split()[0] in EVAL for x in m["sids"]): continue
            v=[x[0][0] for x in s["data"]]; ok=[float(x) if x!="T" else 0 for x in v if x=="T" or x.replace('.','',1).isdigit()]
            if len(ok)<.7*len(v): continue
            e=S.setdefault(sid,dict(sid=sid,name=m["name"],state=st,elev=round(m["elev"]*.3048),ll=m["ll"],w={}))
            e["w"][a]=[len(ok),sum(x>=4 for x in ok),sum(x>=6 for x in ok)]
L=[s for s in S.values() if "2024-11-15" in s["w"]]
for s in L: s["big"]=sum(w[1] for w in s["w"].values())
L.sort(key=lambda s:-s["big"])
pick=[];cnt={}
for s in L:
    if s["big"]<6: break
    if any(math.hypot((s["ll"][0]-p["ll"][0])*.77,s["ll"][1]-p["ll"][1])<.06 for p in pick): continue
    if cnt.get(s["state"],0)>=12: continue
    pick.append(s);cnt[s["state"]]=cnt.get(s["state"],0)+1
    if len(pick)>=80: break
json.dump(pick,open(D+"/stations.json","w"))
print(len(L),len(pick),cnt,"station-winters",sum(len(p["w"]) for p in pick),"days>=6in",sum(w[2] for p in pick for w in p["w"].values()))
for p in pick[:12]: print(p["name"],p["state"],p["elev"],p["w"])
