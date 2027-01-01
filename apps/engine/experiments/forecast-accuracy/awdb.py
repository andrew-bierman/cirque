import json,urllib.request as U,urllib.parse as Q,os,time
D=os.path.expanduser("~/.cache/cirque/accuracy");P=json.load(open(D+"/points_sntl.json"));ids=[p["id"][5:] for p in P]
B='https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?'
W=[("2021-11-14","2022-04-12"),("2022-11-14","2023-01-11"),("2023-12-31","2024-04-17"),("2024-11-14","2025-04-12")]
for a,b in W:
    f=f"{D}/awdb/{a}.json"
    if os.path.exists(f): continue
    out=[]
    for i in range(0,len(ids),40):
        u=B+Q.urlencode(dict(stationTriplets=",".join(ids[i:i+40]),elements="PREC,WTEQ,SNWD",duration="DAILY",beginDate=a,endDate=b,periodRef="START"))
        for t in range(5):
            try: out+=json.load(U.urlopen(U.Request(u,headers={"User-Agent":"weather-check/1.0"}),timeout=180));break
            except Exception as e: print("retry",e,flush=True);time.sleep(15)
        time.sleep(1)
    json.dump(out,open(f,"w"));print(a,len(out),flush=True)
print("ALL DONE")
