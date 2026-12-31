"""Data loading / feature building for big-day experiments. Dev data only (date < 2025-05-01)."""
import json, gzip, os, datetime
import numpy as np

# Built by ../new-snow/{stations,fetch,corpus} on branch feat/retrain-new-snow.
D = os.path.expanduser('~/.cache/cirque/new-snow')
CASES = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                     '../../../../packages/weather-core/evals/powder-days/cases.json.gz')
CUT = '2025-05-01'
MODELS = ['ecmwf_ifs025', 'gfs_seamless', 'ncep_hrrr_conus', 'ncep_nbm_conus']
RICH_NAMES = ([f'psum_{m}' for m in MODELS] +
              ['p_spread', 'p_minm', 'p_maxm', 'p_maxh'] +
              ['t_mean', 't_min', 't_max', 'pw_t'] +
              ['rh', 'wind', 'gust', 'u', 'v', 'cloud', 't700', 'fz'] +
              ['elev', 'lat', 'lon', 'doy_sin', 'doy_cos'])


def load_corpus():
    R = json.load(open(os.path.join(D, 'corpus.json')))
    # HARD RULE: drop sealed rows before anything else. The file holds them; none may be used.
    return [r for r in R if r['date'] < CUT and r.get('set') != 'test']


def load_cases():
    C = json.load(gzip.open(CASES, 'rt'))
    return [c for c in C if c['date'] < CUT]


def load_stations():
    return json.load(open(os.path.join(D, 'stations.json')))


def log_maps(stations):
    """Fitted observation hour and station-winter precip/obs correlation from corpus.log."""
    n2s = {(s['name'], s['state']): s['sid'] for s in stations}
    fit, corr = {}, {}
    with open(os.path.join(D, 'corpus.log')) as fh:
        for line in fh:
            t = line.split()
            if len(t) < 5 or t[0] not in ('2024-01-01', '2024-11-15') or 'hr' not in t:
                continue
            hi = t.index('hr')
            name, state = ' '.join(t[1:hi - 1]), t[hi - 1]
            sid = n2s.get((name, state))
            if sid is None:
                continue
            fit.setdefault(sid, int(t[hi + 1]))
            corr[(sid, t[0])] = float(t[hi + 3])
    return fit, corr


def _arr(hw, key):
    v = hw.get(key)
    if v is None:
        return None
    return np.array([np.nan if x is None else float(x) for x in v], dtype=float)


def rich_feats(hw, elev, lat, lon, date):
    n = len(hw['time'])
    P = []
    for m in MODELS:
        a = _arr(hw, 'precipitation_' + m)
        P.append(np.zeros(n) if a is None else np.nan_to_num(a, nan=0.0))
    P = np.array(P)
    psum = P.sum(1)
    pmean = P.mean(0)
    tvals = [_arr(hw, 'temperature_2m_' + m) for m in MODELS]
    tvals = [a for a in tvals if a is not None]
    if tvals:
        st = np.array(tvals)
        tall = st[~np.isnan(st)]
        t_mean = float(tall.mean()) if tall.size else 0.0
        t_min = float(tall.min()) if tall.size else 0.0
        t_max = float(tall.max()) if tall.size else 0.0
        th = np.nanmean(st, axis=0)
        wsum = pmean.sum()
        if wsum > 1e-6:
            ok = ~np.isnan(th)
            pw_t = float((th[ok] * pmean[ok]).sum() / max(pmean[ok].sum(), 1e-9))
        else:
            pw_t = t_mean
    else:
        t_mean = t_min = t_max = pw_t = 0.0

    def mean_key(pref):
        vs = []
        for m in MODELS:
            a = _arr(hw, pref + m)
            if a is not None:
                vs.append(a[~np.isnan(a)])
        if not vs:
            return np.array([])
        return np.concatenate(vs)

    rh = mean_key('relative_humidity_2m_')
    wind = mean_key('wind_speed_10m_')
    gust = mean_key('wind_gusts_10m_')
    cloud = mean_key('cloud_cover_')
    t700 = mean_key('temperature_700hPa_')
    fz = mean_key('freezing_level_height_')
    us, vv = [], []
    for m in MODELS:
        ws = _arr(hw, 'wind_speed_10m_' + m)
        dr = _arr(hw, 'wind_direction_10m_' + m)
        if ws is None or dr is None:
            continue
        ok = ~np.isnan(ws) & ~np.isnan(dr)
        r = np.deg2rad(dr[ok])
        us.append(-ws[ok] * np.sin(r))
        vv.append(-ws[ok] * np.cos(r))
    u = float(np.concatenate(us).mean()) if us else 0.0
    v = float(np.concatenate(vv).mean()) if vv else 0.0
    doy = datetime.date.fromisoformat(date).timetuple().tm_yday
    ang = 2 * np.pi * doy / 365.25
    f = lambda a, fn: float(fn(a)) if a.size else 0.0
    return np.array([*psum, float(psum.std()), float(psum.min()), float(psum.max()), float(pmean.max()),
                     t_mean, t_min, t_max, pw_t,
                     f(rh, np.mean), f(wind, np.mean), f(gust, np.max), u, v,
                     f(cloud, np.mean), f(t700, np.mean), f(fz, np.mean),
                     float(elev), float(lat), float(lon),
                     float(np.sin(ang)), float(np.cos(ang))], dtype=np.float32)


def _precip_series(om):
    """Multi-model mean precipitation series; window sum matches x[1] (precip mm)."""
    H = om['hourly']
    PK = [k for k in H if k.startswith('precipitation_') and 'probability' not in k]
    n = len(H['time'])
    P = np.zeros(n)
    for i in range(n):
        v = [H[k][i] for k in PK if H[k][i] is not None]
        P[i] = sum(v) / len(v) if v else 0.0
    return P


def attach_train_rich(rows, stations, fit):
    """Attach rich feats from raw om/acis 24h windows; returns (x1_recon, corr)."""
    s_by_id = {s['sid']: s for s in stations}
    by = {}
    for i, r in enumerate(rows):
        by.setdefault((r['st'], r['state']), []).append(i)
    rec, obsx = [], []
    # group by state so each acis file is read once per start date
    by_state = {}
    for (sid, state), idxs in by.items():
        by_state.setdefault(state, []).append((sid, idxs))
    for start in ('2024-01-01', '2024-11-15'):
        s0 = datetime.date.fromisoformat(start)
        for state, items in by_state.items():
            # only rows belonging to this winter
            items = [(sid, [i for i in idxs if (rows[i]['date'] < '2024-07-01') == (start == '2024-01-01')])
                     for sid, idxs in items]
            items = [(sid, idxs) for sid, idxs in items if idxs]
            if not items:
                continue
            acp = os.path.join(D, 'raw', f'acis-{state}-{start}.json')
            if not os.path.exists(acp):
                continue
            ac = json.load(open(acp))
            cell = {}
            for ent in ac['data']:
                sid = ent['meta']['sids'][0].split(' ')[0]
                cell.setdefault(sid, [z[0] if z else [None, 0] for z in ent['data']])
            for sid, idxs in items:
                if sid not in cell:
                    continue
                omp = os.path.join(D, 'raw', f'om-{sid}-{start}.json')
                if not os.path.exists(omp):
                    continue
                om = json.load(open(omp))
                P = _precip_series(om)
                H = om['hourly']
                T = H['time']
                stn = s_by_id[sid]
                cl = cell[sid]
                for i in idxs:
                    r = rows[i]
                    if r.get('x') is None:
                        continue
                    di = (datetime.date.fromisoformat(r['date']) - s0).days
                    if di < 0 or di >= len(cl):
                        continue
                    hh = cl[di][1]
                    Hh = hh if 1 <= hh <= 23 else fit.get(sid, 7)
                    e = di * 24 + Hh
                    a, b = e - 24, e
                    if a < 0 or b > len(T):
                        continue
                    rec.append(float(P[a:b].sum()))
                    obsx.append(float(r['x'][1]))
                    win = {k: H[k][a:b] for k in H if k != 'time'}
                    win['time'] = T[a:b]
                    r['rich'] = rich_feats(win, stn['elev'], stn['ll'][1], stn['ll'][0], r['date'])
    rec, obsx = np.array(rec), np.array(obsx)
    corr = float(np.corrcoef(rec, obsx)[0, 1]) if len(rec) > 1 else float('nan')
    return len(rec), corr


def attach_eval_rich(rows, cases):
    cm = {(c['resort'], c['date']): c for c in cases}
    n = 0
    for r in rows:
        c = cm.get((r['st'], r['date']))
        if c is None:
            continue
        r['rich'] = rich_feats(c['forecast']['hourly'], c['elevationM'],
                               c['latitude'], c['longitude'], r['date'])
        n += 1
    return n


def arr(rows):
    S = [r for r in rows if r.get('x') is not None and (r.get('sf') or 0) > 0.3]
    x = np.array([r['x'] for r in S], dtype=np.float32)
    sf = np.array([r['sf'] for r in S], dtype=np.float32)
    obs = np.array([r['obs'] for r in S], dtype=np.float64)
    y = (obs / sf).astype(np.float32)
    srv = np.array([r['srv'] for r in S], dtype=np.float32) / sf[:, None]
    ph = np.array([[r['pp'][0], r['phys'], r['pp'][1]] for r in S], dtype=np.float32) / sf[:, None]
    return S, x, y, obs, sf, srv, ph


def feature_matrix(S, kind, prior=None):
    """kind: 'x', 'F1', 'F2', 'S1' (S1 = F2 + causal prior cols)."""
    x = np.array([r['x'] for r in S], dtype=np.float32)
    if kind == 'x':
        return x
    f1 = np.array([[r['phys'], r['pp'][0], r['pp'][1], r['srv'][0], r['srv'][1], r['srv'][2]]
                   for r in S], dtype=np.float32)
    base = np.hstack([x, f1])
    if kind == 'F1':
        return base
    rich = np.array([r['rich'] for r in S], dtype=np.float32)
    f2 = np.hstack([base, rich])
    if kind == 'F2':
        return f2
    pr = np.array(prior, dtype=np.float32)
    return np.hstack([f2, pr])
