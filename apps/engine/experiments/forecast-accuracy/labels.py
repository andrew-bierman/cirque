import json,urllib.request as U,os,time,concurrent.futures as cf
os.makedirs("/content/acis",exist_ok=True)
W=[("2021-11-15","2022-04-10"),("2022-11-15","2023-01-09"),("2024-01-01","2024-04-15"),("2024-11-15","2025-04-10")]
ST=["UT","CO","WY","ID","MT","NV","CA","OR","WA","NM","AZ","VT","NH","NY","ME"]
def one(a):
    st,(s,e)=a;f=f"/content/acis/{st}-{s}.json"
    if os.path.exists(f): return f
    for t in range(5):
        try:
            r=U.Request("https://data.rcc-acis.org/MultiStnData",json.dumps(dict(state=st,sdate=s,edate=e,elems=[dict(name="snow",interval="dly",duration="dly",add="t"),dict(name="pcpn",interval="dly",duration="dly",add="t")],meta="name,elev,ll,sids")).encode(),{"content-type":"application/json","User-Agent":"weather-check/1.0"})
            d=U.urlopen(r,timeout=600).read();open(f+".tmp","wb").write(d);os.replace(f+".tmp",f);return f
        except Exception as x: time.sleep(20);err=x
    return f"FAIL {st} {s} {err}"
import threading
def bg():
    with cf.ThreadPoolExecutor(3) as ex:
        for r in ex.map(one,[(st,w) for st in ST for w in W]): print(r,flush=True,file=open("/content/acis.log","a"))
threading.Thread(target=bg,daemon=False).start();print("started")
