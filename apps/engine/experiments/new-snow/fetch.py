import json,os,time,urllib.request as U,urllib.parse as P,urllib.error,sys
D=os.path.dirname(os.path.abspath(__file__));S=json.load(open(D+"/stations.json"))
M="ecmwf_ifs025,ncep_hrrr_conus,ncep_nbm_conus,gfs_seamless"
A=["precipitation","temperature_2m","relative_humidity_2m","wind_speed_10m","wind_gusts_10m","wind_direction_10m","cloud_cover"]
def get(host,q,tries=0):
    try: return json.load(U.urlopen(U.Request(f"https://{host}/v1/forecast?"+P.urlencode(q),headers={"User-Agent":"weather-check/1.0"}),timeout=120))
    except urllib.error.HTTPError as e:
        b=e.read()[:200].decode()
        if e.code==429:
            print("429",b,flush=True)
            if "aily" in b: sys.exit("daily limit reached; resume tomorrow")
            time.sleep(600 if "our" in b else 70);return get(host,q,tries)
        if tries<3: time.sleep(30);return get(host,q,tries+1)
        raise
    except OSError:
        if tries<4: time.sleep(30);return get(host,q,tries+1)
        raise
for a,b in [("2024-11-15","2025-04-10"),("2024-01-01","2024-04-15"),("2025-11-15","2026-04-10")]:
    for s in S:
        f=f"{D}/raw/om-{s['sid']}-{a}.json"
        if a not in s["w"] or os.path.exists(f): continue
        q=dict(latitude=s["ll"][1],longitude=s["ll"][0],elevation=s["elev"],models=M,start_date=a,end_date=b,timezone="auto")
        p=get("previous-runs-api.open-meteo.com",{**q,"hourly":",".join(x+"_previous_day1" for x in A)})
        h=get("historical-forecast-api.open-meteo.com",{**q,"hourly":"temperature_700hPa,freezing_level_height"})
        for k,v in p["hourly"].items(): h["hourly"][k.replace("_previous_day1","")]=v
        json.dump(h,open(f+".tmp","w"));os.replace(f+".tmp",f);print(a,s["name"],s["state"],flush=True);time.sleep(28)
print("ALL DONE")
