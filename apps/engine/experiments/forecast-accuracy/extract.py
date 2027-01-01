# Day-ahead forecasts at fixed points from public archives (NOAA on AWS, WeatherBench2 on GCS).
# For each valid hour v the value comes from the latest run started at least 25 h earlier,
# so leads are 25-30 h (NOAA, 6-hourly runs) or 25-36 h (IFS, 12-hourly runs).
# usage: extract.py MODEL START END   (dates are UTC, inclusive)
import sys, os, json, time, datetime as dt, numpy as np, requests, traceback
import concurrent.futures as cf

MODEL, START, END = sys.argv[1:4]
ROOT = os.environ.get("ROOT", "/content")
OUT = ROOT + "/out"
os.makedirs(OUT, exist_ok=True)
P = json.load(open(ROOT + "/points.json"))
LAT = np.array([p["lat"] for p in P])
LON = np.array([p["lon"] for p in P])
H = dt.timedelta(hours=1)
t0 = dt.datetime.fromisoformat(START)
t1 = dt.datetime.fromisoformat(END) + dt.timedelta(days=2)
VARS = ["prcp", "t2", "rh", "wspd", "wdir", "gust", "t700", "fzl"]

_s = None
def sess():
    global _s
    if _s is None:
        _s = requests.Session()
        _s.mount("https://", requests.adapters.HTTPAdapter(max_retries=requests.adapters.Retry(total=5, backoff_factor=1, status_forcelist=[500, 502, 503, 504])))
    return _s

def get(url, rng=None):
    h = {"Range": f"bytes={rng[0]}-{'' if rng[1] is None else rng[1]}"} if rng else {}
    global _s
    for attempt in range(6):
        try:
            r = sess().get(url, headers=h, timeout=120)
            if r.status_code == 404:
                return None
            r.raise_for_status()
            return r.content
        except Exception:
            if attempt == 5:
                raise
            _s = None
            time.sleep(2 + 3 * attempt)

def url_for(model, init, L):
    d, hh = init.strftime("%Y%m%d"), init.strftime("%H")
    if model == "hrrr":
        return f"https://noaa-hrrr-bdp-pds.s3.amazonaws.com/hrrr.{d}/conus/hrrr.t{hh}z.wrfsfcf{L:02d}.grib2"
    if model == "gfs":
        return f"https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.{d}/{hh}/atmos/gfs.t{hh}z.pgrb2.0p25.f{L:03d}"
    if model == "nbm":
        return f"https://noaa-nbm-grib2-pds.s3.amazonaws.com/blend.{d}/{hh}/core/blend.t{hh}z.core.f{L:03d}.co.grib2"

def wanted(model, L):
    f = f"{L} hour fcst"
    if model == "hrrr":
        return {"prcp": ("APCP", "surface", f"{L-1}-{L} hour acc fcst"), "t2": ("TMP", "2 m above ground", f), "rh": ("RH", "2 m above ground", f),
                "u": ("UGRD", "10 m above ground", f), "v": ("VGRD", "10 m above ground", f), "gust": ("GUST", "surface", f)}
    if model == "gfs":
        return {"prcp": ("APCP", "surface", f"24-{L} hour acc fcst"), "t2": ("TMP", "2 m above ground", f), "rh": ("RH", "2 m above ground", f),
                "u": ("UGRD", "10 m above ground", f), "v": ("VGRD", "10 m above ground", f), "gust": ("GUST", "surface", f),
                "t700": ("TMP", "700 mb", f), "fzl": ("HGT", "0C isotherm", f)}
    if model == "nbm":
        return {"prcp": ("APCP", "surface", f"{L-1}-{L} hour acc fcst"), "t2": ("TMP", "2 m above ground", f), "rh": ("RH", "2 m above ground", f),
                "wspd": ("WIND", "10 m above ground", f), "wdir": ("WDIR", "10 m above ground", f), "gust": ("GUST", "10 m above ground", f)}

def ranges(idx_text, want):
    rows = [l.split(":") for l in idx_text.strip().split("\n")]
    out = {}
    for i, r in enumerate(rows):
        if len(r) < 6:
            continue
        extra = ":".join(r[6:]).strip()
        for k, (var, lev, fc) in want.items():
            if k not in out and r[3] == var and r[4] == lev and r[5] == fc and extra == "":
                end = int(rows[i + 1][1]) - 1 if i + 1 < len(rows) else None
                out[k] = (int(r[1]), end)
    return out

_gi = {}
def grid_index(model, h):
    import eccodes
    f = f"{ROOT}/gidx_{model}.npy"
    if model in _gi:
        return _gi[model]
    if not os.path.exists(f):
        from scipy.spatial import cKDTree
        la = eccodes.codes_get_array(h, "latitudes")
        lo = eccodes.codes_get_array(h, "longitudes")
        xyz = lambda a, o: np.c_[np.cos(np.radians(a)) * np.cos(np.radians(o)), np.cos(np.radians(a)) * np.sin(np.radians(o)), np.sin(np.radians(a))]
        d, ix = cKDTree(xyz(la, lo)).query(xyz(LAT, LON))
        lat_sel, lon_sel = la[ix], lo[ix]
        # Rows stored in alternating direction (NBM): values are in stored order, coordinates are not.
        if eccodes.codes_get(h, "alternativeRowScanning"):
            nx = eccodes.codes_get(h, "Nx"); row, col = ix // nx, ix % nx
            ix = np.where(row % 2 == 1, row * nx + (nx - 1 - col), ix)
        tmp = f + f".{os.getpid()}.npy"
        np.save(tmp, np.c_[ix, d * 6371, lat_sel, lon_sel])
        os.replace(tmp, f)
    _gi[model] = np.load(f)[:, 0].astype(int)
    return _gi[model]

def decode(model, b):
    import eccodes
    h = eccodes.codes_new_from_message(b)
    try:
        ix = grid_index(model, h)
        v = eccodes.codes_get_values(h)[ix].astype("f4")
        miss = eccodes.codes_get(h, "missingValue")
        v[(v == miss) | (v > 9e9)] = np.nan
        return v
    finally:
        eccodes.codes_release(h)

def task_grib(args):
    model, init = args
    out = np.full((6, len(P), len(VARS)), np.nan, "f4")
    prev = None
    try:
        for j, L in enumerate(range(25, 31)):
            u = url_for(model, init, L)
            idx = get(u + ".idx")
            if idx is None:
                prev = None
                continue
            rg = ranges(idx.decode(), wanted(model, L))
            g = {}
            for k, r in rg.items():
                b = get(u, r)
                if b is not None:
                    g[k] = decode(model, b)
            if "prcp" in g:
                if model == "gfs":
                    acc = g["prcp"]
                    out[j, :, 0] = acc if L == 25 else (acc - prev if prev is not None else np.nan)
                    prev = acc
                else:
                    out[j, :, 0] = g["prcp"]
            elif model == "gfs":
                prev = None
            if "t2" in g: out[j, :, 1] = g["t2"] - 273.15
            if "rh" in g: out[j, :, 2] = g["rh"]
            if "u" in g and "v" in g:
                out[j, :, 3] = np.hypot(g["u"], g["v"]) * 3.6
                out[j, :, 4] = (np.degrees(np.arctan2(-g["u"], -g["v"]))) % 360
            if "wspd" in g: out[j, :, 3] = g["wspd"] * 3.6
            if "wdir" in g: out[j, :, 4] = g["wdir"]
            if "gust" in g: out[j, :, 5] = g["gust"] * 3.6
            if "t700" in g: out[j, :, 6] = g["t700"] - 273.15
            if "fzl" in g: out[j, :, 7] = g["fzl"]
        return init, [init + L * H for L in range(25, 31)], out, None
    except Exception:
        return init, [init + L * H for L in range(25, 31)], out, traceback.format_exc()[-400:]

# ---- IFS HRES 0.25 deg from WeatherBench2 (00/12 UTC runs, 6-hourly steps, through 2023-01-10)
WB = "https://storage.googleapis.com/weatherbench2/datasets/hres/2016-2022-0012-1440x721.zarr"
_wb = {}
def wb_meta():
    if not _wb:
        import numcodecs
        m = json.loads(get(WB + "/.zmetadata"))["metadata"]
        _wb["m"] = m
        def arr(name):
            z = m[name + "/.zarray"]
            b = get(f"{WB}/{name}/0")
            if z.get("compressor"):
                b = numcodecs.get_codec(z["compressor"]).decode(b)
            return np.frombuffer(b, z["dtype"])
        _wb["lat"], _wb["lon"], _wb["time"], _wb["lead"] = arr("latitude"), arr("longitude"), arr("time"), arr("prediction_timedelta")
        _wb["tunits"] = m["time/.zattrs"]["units"]
        _wb["iy"] = np.abs(_wb["lat"][None, :] - LAT[:, None]).argmin(1)
        _wb["ix"] = np.abs(((_wb["lon"][None, :] - (LON[:, None] % 360) + 180) % 360) - 180).argmin(1)
    return _wb

def wb_chunk(var, ti, li):
    import numcodecs
    w = wb_meta()
    z = w["m"][var + "/.zarray"]
    b = get(f"{WB}/{var}/{ti}.{li}.0.0")
    if b is None:
        return None
    a = np.frombuffer(numcodecs.get_codec(z["compressor"]).decode(b), z["dtype"]).reshape(z["chunks"][-2:])
    return a[w["iy"], w["ix"]].astype("f4")

def task_ifs(init):
    w = wb_meta()
    out = np.full((12, len(P), len(VARS)), np.nan, "f4")
    vt = [init + L * H for L in range(25, 37)]
    try:
        assert "hours since 2016-01-01" in w["tunits"], w["tunits"]
        hrs = int((init - dt.datetime(2016, 1, 1)).total_seconds() // 3600)
        ti = int(np.searchsorted(w["time"], hrs))
        if ti >= len(w["time"]) or w["time"][ti] != hrs:
            return init, vt, out, "no run"
        lead_h = (w["lead"].astype("i8") // 3_600_000_000_000) if w["lead"].max() > 1e6 else w["lead"].astype("i8")
        li = {int(h): i for i, h in enumerate(lead_h)}
        T = {L: wb_chunk("2m_temperature", ti, li[L]) for L in (24, 30, 36)}
        U = {L: wb_chunk("10m_u_component_of_wind", ti, li[L]) for L in (24, 30, 36)}
        V = {L: wb_chunk("10m_v_component_of_wind", ti, li[L]) for L in (24, 30, 36)}
        R = {L: wb_chunk("total_precipitation_6hr", ti, li[L]) for L in (30, 36)}
        for j, L in enumerate(range(25, 37)):
            a, b = (24, 30) if L <= 30 else (30, 36)
            f = (L - a) / 6
            if R[b] is not None: out[j, :, 0] = np.maximum(R[b], 0) * 1000 / 6
            if T[a] is not None and T[b] is not None: out[j, :, 1] = T[a] * (1 - f) + T[b] * f - 273.15
            if U[a] is not None and U[b] is not None:
                u, v = U[a] * (1 - f) + U[b] * f, V[a] * (1 - f) + V[b] * f
                out[j, :, 3] = np.hypot(u, v) * 3.6
                out[j, :, 4] = np.degrees(np.arctan2(-u, -v)) % 360
        return init, vt, out, None
    except Exception:
        return init, vt, out, traceback.format_exc()[-400:]

# ---- IFS open data (00/12 UTC runs, 3-hourly steps; 0.4 deg before 2024-02-29, then 0.25 deg)
EC = "https://storage.googleapis.com/ecmwf-open-data"
def task_ifsod(init):
    out = np.full((12, len(P), len(VARS)), np.nan, "f4")
    vt = [init + L * H for L in range(25, 37)]
    try:
        d, hh = init.strftime("%Y%m%d"), init.strftime("%H")
        F = {}
        for step in (24, 27, 30, 33, 36):
            got = None
            for key, path in (("ifsod25", f"{d}/{hh}z/ifs/0p25/oper"), ("ifsod40", f"{d}/{hh}z/0p4-beta/oper"), ("ifsod40", f"{d}/{hh}z/ifs/0p4-beta/oper")):
                u = f"{EC}/{path}/{d}{hh}0000-{step}h-oper-fc"
                ix = get(u + ".index")
                if ix is not None:
                    got = (key, u, ix); break
            if got is None:
                continue
            key, u, ix = got
            g = {}
            for line in ix.decode().strip().split("\n"):
                r = json.loads(line)
                if r.get("levtype") == "sfc" and r.get("param") in ("tp", "2t", "10u", "10v", "2d"):
                    g[r["param"]] = decode(key, get(u + ".grib2", (r["_offset"], r["_offset"] + r["_length"] - 1)))
            F[step] = g
        for j, L in enumerate(range(25, 37)):
            b = 24 + 3 * ((L - 24 + 2) // 3); a = b - 3; f = (L - a) / 3
            if a not in F or b not in F: continue
            A, B = F[a], F[b]
            if "tp" in A and "tp" in B: out[j, :, 0] = np.maximum(B["tp"] - A["tp"], 0) * 1000 / 3
            if "2t" in A and "2t" in B:
                t = A["2t"] * (1 - f) + B["2t"] * f - 273.15
                out[j, :, 1] = t
                if "2d" in A and "2d" in B:
                    td = A["2d"] * (1 - f) + B["2d"] * f - 273.15
                    es = lambda x: 6.112 * np.exp(17.62 * x / (243.12 + x))
                    out[j, :, 2] = np.clip(100 * es(td) / es(t), 1, 100)
            if "10u" in A and "10u" in B:
                uu, vv = A["10u"] * (1 - f) + B["10u"] * f, A["10v"] * (1 - f) + B["10v"] * f
                out[j, :, 3] = np.hypot(uu, vv) * 3.6
                out[j, :, 4] = np.degrees(np.arctan2(-uu, -vv)) % 360
        return init, vt, out, None
    except Exception:
        return init, vt, out, traceback.format_exc()[-400:]

def orography():
    """Model terrain height at the chosen grid points (for lapse-correcting 2 m temperature)."""
    try:
        if MODEL == "hrrr":
            u = url_for("hrrr", t0, 0); want = {"z": ("HGT", "surface", "anl")}
        elif MODEL == "gfs":
            u = url_for("gfs", t0, 0); want = {"z": ("HGT", "surface", "anl")}
        elif MODEL == "ifs":
            w = wb_meta()
            for name in ("geopotential_at_surface",):
                if name + "/.zarray" in w["m"]:
                    import numcodecs
                    z = w["m"][name + "/.zarray"]
                    key = ".".join("0" for _ in z["shape"])
                    a = np.frombuffer(numcodecs.get_codec(z["compressor"]).decode(get(f"{WB}/{name}/{key}")), z["dtype"]).reshape(z["shape"])
                    return a[w["iy"], w["ix"]] / 9.80665
            return np.full(len(P), np.nan)
        else:
            return np.full(len(P), np.nan)
        rg = ranges(get(u + ".idx").decode(), want)
        return decode(MODEL, get(u, rg["z"]))
    except Exception:
        print("orography failed", traceback.format_exc()[-300:], flush=True)
        return np.full(len(P), np.nan)

if __name__ == "__main__":
    step = 12 if MODEL in ("ifs", "ifsod") else 6
    first = (t0 - 37 * H).replace(minute=0, second=0, microsecond=0)
    first -= dt.timedelta(hours=first.hour % step)
    inits = []
    i = first
    while i + 25 * H < t1:
        inits.append(i)
        i += step * H
    times = [t0 + k * H for k in range(int((t1 - t0) / H))]
    tix = {t: k for k, t in enumerate(times)}
    data = np.full((len(times), len(P), len(VARS)), np.nan, "f4")
    gelev = orography()
    print(MODEL, START, END, "runs", len(inits), "points", len(P), "orog ok", int(np.isfinite(gelev).sum()), flush=True)
    if MODEL == "ifsod":
        task_ifsod(inits[len(inits) // 2]); task_ifsod(inits[-1])
    elif MODEL != "ifs":
        task_grib((MODEL, inits[len(inits) // 2]))  # builds the grid index once before forking
    errs = 0; done = 0; t_start = time.time()
    with cf.ProcessPoolExecutor(int(os.environ.get("WORKERS", "12"))) as ex:
        it = ex.map(task_ifs, inits, chunksize=1) if MODEL == "ifs" else ex.map(task_ifsod, inits, chunksize=1) if MODEL == "ifsod" else ex.map(task_grib, [(MODEL, i) for i in inits], chunksize=1)
        for init, vt, out, err in it:
            done += 1
            if err:
                errs += 1
                if errs <= 20: print("ERR", init, err.replace("\n", " | ")[-300:], flush=True)
            for j, t in enumerate(vt):
                if t in tix: data[tix[t]] = out[j]
            if done % 50 == 0:
                print(done, "/", len(inits), "errs", errs, "elapsed", int(time.time() - t_start), "prcp coverage", float(np.isfinite(data[:, 0, 0]).mean().round(3)), flush=True)
    f = f"{OUT}/{MODEL}_{START}_{END}.npz"
    np.savez_compressed(f, data=data, times=np.array([t.isoformat() for t in times]), vars=np.array(VARS), gelev=gelev, ids=np.array([p["id"] for p in P]))
    cov = np.isfinite(data).mean((0, 1)).round(3)
    print("DONE", f, "errs", errs, "coverage", dict(zip(VARS, cov.tolist())), "mean prcp", float(np.nanmean(data[:, :, 0]).round(4)), "mean t2", float(np.nanmean(data[:, :, 1]).round(2)), flush=True)
