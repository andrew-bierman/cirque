# SNOTEL station-days: measured precipitation / water / depth change next to each model's day-ahead liquid total.
import json,os,sys,glob,numpy as np,pandas as pd,datetime as dt
R="/content/sn";P=json.load(open(R+"/points.json"));pix={p["id"][5:]:i for i,p in enumerate(P)}
AW={"2021-11-15_2022-04-10":"2021-11-14","2022-11-15_2023-01-09":"2022-11-14","2024-01-01_2024-04-15":"2023-12-31","2024-11-15_2025-04-10":"2024-11-14"}
rows=[]
for W,af in AW.items():
    Z={}
    for m in ["ifs","ifsod","hrrr","nbm","gfs"]:
        f=f"{R}/out/{m}_{W}.npz"
        if os.path.exists(f): Z["ifs" if m=="ifsod" else m]=np.load(f)
    if "gfs" not in Z or not os.path.exists(f"{R}/awdb/{af}.json"): print("skip",W);continue
    times=[dt.datetime.fromisoformat(t) for t in Z["gfs"]["times"]];t0=times[0];NT=len(times)
    D={m:Z[m]["data"] for m in Z};gel={m:Z[m]["gelev"] for m in Z}
    for s in json.load(open(f"{R}/awdb/{af}.json")):
        tr=s["stationTriplet"]
        if tr not in pix: continue
        pi=pix[tr];p=P[pi];E={}
        for e in s["data"]:
            E[e["stationElement"]["elementCode"]]={v["date"][:10]:v.get("value") for v in e["values"]}
        if "PREC" not in E and "WTEQ" not in E: continue
        days=sorted(set(E.get("PREC",{}))|set(E.get("WTEQ",{})))
        for d in days:
            d1=(dt.date.fromisoformat(d)+dt.timedelta(days=1)).isoformat()
            def inc(k,f):
                a,b=E.get(k,{}).get(d),E.get(k,{}).get(d1)
                return None if a is None or b is None else (b-a)*f
            dp,dw,ds=inc("PREC",25.4),inc("WTEQ",25.4),inc("SNWD",2.54)
            if dp is None and dw is None: continue
            s_utc=dt.datetime.fromisoformat(d)-dt.timedelta(hours=p["tz"]);si=int((s_utc-t0).total_seconds()//3600)+1
            if si<0 or si+24>NT: continue
            r=dict(id=tr,state=p["state"],elev=p["elev"],lat=p["lat"],lon=p["lon"],date=d,w=W,dprec=dp,dwteq=dw,dsnwd=ds)
            for m in Z:
                x=D[m][si:si+24,pi,:]
                r["q_"+m]=float(np.nansum(x[:,0])) if np.isfinite(x[:,0]).sum()>=18 else np.nan
                r["t_"+m]=float(np.nanmean(x[:,1]))
                r["ge_"+m]=float(gel[m][pi])
            g=D["gfs"][si:si+24,pi,:];r["t700"]=float(np.nanmean(g[:,6]));r["wspd_hrrr"]=float(np.nanmean(D["hrrr"][si:si+24,pi,3])) if "hrrr" in Z else np.nan
            r["wdir_gfs"]=float(np.degrees(np.arctan2(np.nanmean(np.sin(np.radians(g[:,4]))),np.nanmean(np.cos(np.radians(g[:,4])))))%360)
            rows.append(r)
    print(W,len(rows),flush=True)
d=pd.DataFrame(rows);d.to_pickle("/content/sn/sn_days.pkl");print(len(d),d.w.value_counts().to_dict(),d.columns.tolist())
