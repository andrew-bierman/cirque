"""Big snow day experiments. Dev data only: asserts all dates < 2025-05-01."""
import json, os, datetime, bisect, warnings
from collections import defaultdict
import numpy as np
import lightgbm as lgb
from sklearn.isotonic import IsotonicRegression

warnings.filterwarnings('ignore')
import data

OUT = os.path.expanduser('~/.cache/cirque/big-days')
os.makedirs(OUT, exist_ok=True)
R = data.load_corpus()
C = data.load_cases()
ST = data.load_stations()
assert max(r['date'] for r in R) < data.CUT
assert max(c['date'] for c in C) < data.CUT
fit, corr = data.log_maps(ST)
T = [r for r in R if r['set'] == 'train']
EV = [r for r in R if r['set'] == 'eval']
nrec, pcorr = data.attach_train_rich(T, ST, fit)
nev = data.attach_eval_rich(EV, C)

S, x, y, obs, sf, _srv_u, _ph_u = data.arr(T)
SE, xE, yE, obsE, sfE, _srvE_u, _phE_u = data.arr(EV)
srv_cm = np.array([r['srv'] for r in S], dtype=np.float32)
ph_cm = np.array([[r['pp'][0], r['phys'], r['pp'][1]] for r in S], dtype=np.float32)
srvE_cm = np.array([r['srv'] for r in SE], dtype=np.float32)
phE_cm = np.array([[r['pp'][0], r['phys'], r['pp'][1]] for r in SE], dtype=np.float32)
dates = np.array([r['date'] for r in S])
datesE = np.array([r['date'] for r in SE])
rich = np.array([r['rich'] for r in S], dtype=np.float32)
richE = np.array([r['rich'] for r in SE], dtype=np.float32)


def causal_stats(tgt_st, tgt_date, src_st, src_date, src_obs, src_val, ks=(25,)):
    bys = defaultdict(list)
    for st, d, o, v in zip(src_st, src_date, src_obs, src_val):
        bys[st].append((d, float(o), float(v)))
    pre = {}
    for st, arr in bys.items():
        arr.sort()
        ds = [a[0] for a in arr]
        co = np.concatenate([[0.0], np.cumsum([a[1] for a in arr])])
        cv = np.concatenate([[0.0], np.cumsum([a[2] for a in arr])])
        pre[st] = (ds, co, cv)
    res = {k: np.zeros(len(tgt_st), dtype=np.float32) for k in ks}
    cnt = np.zeros(len(tgt_st), dtype=np.float32)
    for i, (st, td) in enumerate(zip(tgt_st, tgt_date)):
        if st not in pre:
            continue
        ds, co, cv = pre[st]
        cut = (datetime.date.fromisoformat(td) - datetime.timedelta(days=1)).isoformat()
        j = bisect.bisect_left(ds, cut)
        cnt[i] = j
        for k in ks:
            res[k][i] = (co[j] + k) / (cv[j] + k)
    res['n'] = cnt
    return res


src_all = ([r['st'] for r in T], [r['date'] for r in T],
           [r['obs'] for r in T], [r['phys'] for r in T])
prS = causal_stats([r['st'] for r in S], dates.tolist(), *src_all, ks=(10, 25, 100))
src_ev = ([r['st'] for r in EV], [r['date'] for r in EV],
          [r['obs'] for r in EV], [r['phys'] for r in EV])
prE = causal_stats([r['st'] for r in SE], datesE.tolist(), *src_ev, ks=(10, 25, 100))

F1 = np.hstack([x, ph_cm / sf[:, None], srv_cm / sf[:, None]])
F2 = np.hstack([F1, rich])
F1E = np.hstack([xE, phE_cm / sfE[:, None], srvE_cm / sfE[:, None]])
F2E = np.hstack([F1E, richE])


def mkfeats(base, extra, pr):
    out = {'x': base[:, :14] if base.shape[1] > 14 else base, 'F1': base}
    if extra is not None:
        out['F2'] = extra
        out['S1'] = np.hstack([extra, pr[25][:, None], pr['n'][:, None]])
        out['S1k10'] = np.hstack([extra, pr[10][:, None], pr['n'][:, None]])
        out['S1k100'] = np.hstack([extra, pr[100][:, None], pr['n'][:, None]])
    return out


FEAT_S = mkfeats(F1, F2, prS)
FEAT_E = mkfeats(F1E, F2E, prE)

st_order = sorted({r['st'] for r in T})
np.random.default_rng(0).shuffle(st_order)
folds = [set(st_order[i::4]) for i in range(4)]
fmap = {st: i for i, f in enumerate(folds) for st in f}
fold_id = np.array([fmap[r['st']] for r in S])
bad_lab = np.array([(r['obs'] == 0 and r['phys'] >= 10) or (r['obs'] >= 10 and r['phys'] < 0.5) for r in S])
win = ['2024-01-01' if r['date'] < '2024-07-01' else '2024-11-15' for r in S]
corr_ok = np.array([corr.get((r['st'], w), 0.0) >= 0.5 for r, w in zip(S, win)])

BASE_P = dict(num_leaves=8, min_data_in_leaf=60, learning_rate=.03, feature_fraction=.7,
              bagging_fraction=.7, bagging_freq=1, num_threads=3, verbose=-1)


class Model:
    def __init__(self, fn):
        self.predict = fn


def lgb_params(alpha, seed, loss):
    p = dict(BASE_P, seed=seed, bagging_seed=seed, feature_fraction_seed=seed)
    if alpha != .5:
        p.update(objective='quantile', alpha=alpha)
    elif loss == 'L1':
        p.update(objective='huber', alpha=15.)
    elif loss == 'L2':
        p.update(objective='huber', alpha=30.)
    elif loss == 'L3':
        p.update(objective='quantile', alpha=.5)
    elif loss == 'L4':
        p.update(objective='quantile', alpha=.6)
    elif loss == 'L5':
        p.update(objective='tweedie', tweedie_variance_power=1.3)
    else:
        p.update(objective='regression')
    return p


def train_models(X, o, s, ph, cfg, rounds=250, seeds=4):
    phys = ph[:, 1]
    tm = cfg.get('target')
    yy = o / s if tm is None else (o if tm == 'T1' else o - phys)
    wk = cfg.get('weight')
    if wk == 'W1':
        ww = 1 + np.minimum(o, 30) / 10
    elif wk == 'W2':
        ww = 1 + 3.0 * (o >= 15)
    elif wk == 'W3':
        ww = 1 + phys / 10
    else:
        ww = None
    ds = lgb.Dataset(X, yy, weight=ww, free_raw_data=False)
    ms = [[lgb.train(lgb_params(a, sd, cfg.get('loss')), ds, rounds) for sd in range(seeds)]
          for a in (.1, .5, .9)]

    def predict(Xte, sf_te, ph_te):
        raw = np.column_stack([np.mean([b.predict(Xte) for b in ms[k]], 0) for k in range(3)])
        if tm is None:
            q = raw * sf_te[:, None]
        elif tm == 'T1':
            q = raw
        else:
            q = raw + ph_te[:, 1][:, None]
        w = np.clip((Xte[:, 1] - .5) / (2 - .5), 0, 1)[:, None]
        out = ph_te + (q - ph_te) * w
        return np.sort(np.maximum(out, 0), 1).astype(np.float32)
    return Model(predict)


def metrics(p, o):
    p = np.asarray(p, dtype=float)
    p50 = p[:, 1]
    m15, m30 = o >= 15, o >= 30
    kap = lambda m: float(p50[m].sum() / o[m].sum()) if m.any() and o[m].sum() > 0 else float('nan')
    fc = p50 >= 15
    Q = np.array([.1, .5, .9])
    d = o[:, None] - p
    cov = p50 >= 1
    return dict(
        mae_all=float(np.abs(p50 - o).mean()),
        mae15=float(np.abs(p50[m15] - o[m15]).mean()) if m15.any() else float('nan'),
        cap15=kap(m15), cap30=kap(m30),
        fc15=float(p50[fc].sum() / o[fc].sum()) if fc.any() and o[fc].sum() > 0 else float('nan'),
        n_fc15=int(fc.sum()),
        pod15=float((p50[m15] >= 10).mean()) if m15.any() else float('nan'),
        far15=float((o[fc] < 7.5).mean()) if fc.any() else float('nan'),
        pinball=float(np.maximum(Q * d, (Q - 1) * d).mean()),
        coverage=float(((o >= p[:, 0]) & (o <= p[:, 2]))[cov].mean()) if cov.any() else float('nan'),
        dry_mean=float(p50[o == 0].mean()) if (o == 0).any() else float('nan'))


def boot_ci(o, pv, pb, dd, reps=1000):
    ud, inv = np.unique(dd, return_inverse=True)
    nd = len(ud)
    out = {}
    for name, mask in (('all', np.ones(len(o), bool)), ('15', o >= 15)):
        n = np.bincount(inv[mask], minlength=nd).astype(float)
        v = np.bincount(inv[mask], weights=np.abs(pv[mask, 1] - o[mask]), minlength=nd)
        b = np.bincount(inv[mask], weights=np.abs(pb[mask, 1] - o[mask]), minlength=nd)
        rng = np.random.default_rng(0)
        W = rng.multinomial(nd, np.full(nd, 1.0 / nd), size=reps)
        nW = W @ n
        ok = nW > 0
        delta = (W @ v)[ok] / nW[ok] - (W @ b)[ok] / nW[ok]
        pt = float(v.sum() / n.sum() - b.sum() / n.sum()) if n.sum() else float('nan')
        lo, hi = (float(x) for x in np.percentile(delta, [2.5, 97.5]))
        out[name] = (pt, lo, hi)
    return out


def cv_run(cfg):
    X = FEAT_S[cfg.get('feat', 'x')]
    pred = np.zeros((len(S), 3), np.float32)
    for fi in range(4):
        tr = np.where(fold_id != fi)[0]
        te = np.where(fold_id == fi)[0]
        if cfg.get('label') == 'Q1':
            tr = tr[~bad_lab[tr]]
        elif cfg.get('label') == 'Q2':
            tr = tr[corr_ok[tr]]
        mod = train_models(X[tr], obs[tr], sf[tr], ph_cm[tr], cfg)
        pred[te] = mod.predict(X[te], sf[te], ph_cm[te])
    return pred


def iso_apply(pred, kind):
    out = pred.copy()
    for fi in range(4):
        te = fold_id == fi
        oth = ~te
        p, yv = pred[oth, 1], obs[oth]
        if kind == 'C1':
            ir = IsotonicRegression(out_of_bounds='clip').fit(p, yv)
            out[te, 1] = ir.predict(pred[te, 1])
        else:
            qs = np.unique(np.quantile(p, np.linspace(0, 1, 21)))
            if len(qs) < 2:
                continue
            bins = np.clip(np.digitize(p, qs[1:-1]), 0, len(qs) - 2)
            bx, by = [], []
            for b in range(len(qs) - 1):
                m = bins == b
                if m.sum() < 10:
                    continue
                bx.append(float(np.median(p[m])))
                by.append(float(np.median(yv[m])))
            if len(bx) < 2:
                continue
            ir = IsotonicRegression(out_of_bounds='clip').fit(bx, by)
            out[te, 1] = ir.predict(pred[te, 1])
        out[te] = np.sort(np.maximum(out[te], 0), 1)
    return out.astype(np.float32)


def site_factor(pred50, st, o, dd):
    r = causal_stats(st, dd, st, dd, o, pred50, ks=(25,))[25]
    return np.clip(r, 0.7, 1.8)


def apply_site(pred, fac):
    return np.sort(np.maximum(pred * fac[:, None], 0), 1).astype(np.float32)


PREDS, MET = {}, {}


def record(name, p, base=None):
    PREDS[name] = p
    m = metrics(p, obs)
    if base is not None:
        ci = boot_ci(obs, p, base, dates)
        m['d_all'], m['d_15'] = ci['all'], ci['15']
    MET[name] = m


b0 = cv_run({})
PREDS['B0'] = b0
MET['B0'] = metrics(b0, obs)
LIVE = np.sort(np.maximum(srv_cm, 0), 1).astype(np.float32)
PHYS = np.sort(np.maximum(ph_cm, 0), 1).astype(np.float32)
for nm, pp in (('LIVE', LIVE), ('PHYS', PHYS)):
    record(nm, pp, base=b0)

VAR = {
    'W1': {'weight': 'W1'}, 'W2': {'weight': 'W2'}, 'W3': {'weight': 'W3'},
    'L1': {'loss': 'L1'}, 'L2': {'loss': 'L2'}, 'L3': {'loss': 'L3'},
    'L4': {'loss': 'L4'}, 'L5': {'loss': 'L5'},
    'T1': {'target': 'T1'}, 'T2': {'target': 'T2'},
    'F1': {'feat': 'F1'}, 'F2': {'feat': 'F2'}, 'S1': {'feat': 'S1'},
    'S1k10': {'feat': 'S1k10'}, 'S1k100': {'feat': 'S1k100'},
    'Q1': {'label': 'Q1'}, 'Q2': {'label': 'Q2'},
}
for nm, cfg in VAR.items():
    p = cv_run(cfg)
    record(nm, p, base=b0)
    print('done', nm, round(MET[nm]['mae15'], 3), flush=True)

c1 = iso_apply(b0, 'C1')
record('C1', c1, base=b0)
c2 = iso_apply(b0, 'C2')
record('C2', c2, base=b0)
facB = site_factor(b0[:, 1], [r['st'] for r in S], obs, dates.tolist())
c3 = apply_site(b0, facB)
record('C3', c3, base=b0)
c3live = apply_site(LIVE, facB)
record('C3live', c3live, base=b0)
print('done calib', flush=True)

cats = [['W1', 'W2', 'W3'], ['L1', 'L2', 'L3', 'L4', 'L5'], ['T1', 'T2'],
        ['F1', 'F2', 'S1', 'S1k10', 'S1k100'], ['Q1', 'Q2']]
qual = lambda n: (MET[n]['mae15'] < MET['B0']['mae15'] - 1e-9 and
                  MET[n]['mae_all'] <= MET['B0']['mae_all'] + 1e-9)
picked = []
best_cfg = {}
for cat in cats:
    q = [n for n in cat if qual(n)]
    if q:
        bn = min(q, key=lambda n: MET[n]['mae15'])
        picked.append(bn)
        best_cfg.update(VAR[bn])
# tweedie cannot train on negative residual targets; keep the stronger of the two
if best_cfg.get('loss') == 'L5' and best_cfg.get('target') == 'T2':
    if MET['T2']['mae15'] <= MET['L5']['mae15']:
        picked.remove('L5')
        best_cfg.pop('loss', None)
    else:
        picked.remove('T2')
        best_cfg.pop('target', None)
best_calib = None
qcal = [n for n in ('C1', 'C2', 'C3') if qual(n)]
if qcal:
    best_calib = min(qcal, key=lambda n: MET[n]['mae15'])
best_raw = cv_run(best_cfg) if best_cfg else b0.copy()
best_pred = best_raw.copy()
if best_calib in ('C1', 'C2'):
    best_pred = iso_apply(best_pred, best_calib)
elif best_calib == 'C3':
    fac_best = site_factor(best_pred[:, 1], [r['st'] for r in S], obs, dates.tolist())
    best_pred = apply_site(best_pred, fac_best)
record('BEST', best_pred, base=b0)
best_desc = ('BEST = B0' if not picked and not best_calib else
             'BEST = B0 + ' + ' + '.join(picked + ([best_calib] if best_calib else [])))
print('done BEST:', best_desc, round(MET['BEST']['mae15'], 3), flush=True)

# ---------------- temporal split ----------------
tr_t = np.where(dates < '2024-07-01')[0]
te_t = np.where(dates >= '2024-07-01')[0]
temporal = {}
tb0 = None
for nm, cfg in (('B0', {}), ('F2', {'feat': 'F2'}), ('S1', {'feat': 'S1'}), ('BEST', best_cfg)):
    X = FEAT_S[cfg.get('feat', 'x')]
    idx = tr_t.copy()
    if cfg.get('label') == 'Q1':
        idx = idx[~bad_lab[idx]]
    elif cfg.get('label') == 'Q2':
        idx = idx[corr_ok[idx]]
    mod = train_models(X[idx], obs[idx], sf[idx], ph_cm[idx], cfg)
    pred = mod.predict(X[te_t], sf[te_t], ph_cm[te_t])
    if nm == 'BEST' and best_calib:
        if best_calib in ('C1', 'C2'):
            ptr = mod.predict(X[idx], sf[idx], ph_cm[idx])
            ir = IsotonicRegression(out_of_bounds='clip').fit(ptr[:, 1], obs[idx])
            pred = pred.copy()
            pred[:, 1] = ir.predict(pred[:, 1])
            pred = np.sort(np.maximum(pred, 0), 1).astype(np.float32)
        else:
            st_te = [S[i]['st'] for i in te_t]
            fac = site_factor(pred[:, 1], st_te, obs[te_t], dates[te_t].tolist())
            pred = apply_site(pred, fac)
    ot, dt = obs[te_t], dates[te_t]
    m = metrics(pred, ot)
    if nm == 'B0':
        tb0 = pred
    else:
        ci = boot_ci(ot, pred, tb0, dt)
        m['d_all'], m['d_15'] = ci['all'], ci['15']
    temporal[nm] = m
    print('done temporal', nm, round(m['mae15'], 3), flush=True)

# ---------------- dev resorts ----------------
stE_arr = np.array([r['st'] for r in SE])


def dev_pred(cfg):
    X = FEAT_S[cfg.get('feat', 'x')]
    idx = np.arange(len(S))
    if cfg.get('label') == 'Q1':
        idx = idx[~bad_lab[idx]]
    elif cfg.get('label') == 'Q2':
        idx = idx[corr_ok[idx]]
    mod = train_models(X[idx], obs[idx], sf[idx], ph_cm[idx], cfg)
    return mod.predict(FEAT_E[cfg.get('feat', 'x')], sfE, phE_cm)


devB0 = dev_pred({})
devC3 = apply_site(devB0, site_factor(devB0[:, 1], stE_arr, obsE, datesE.tolist()))
devRaw = devB0.copy() if not best_cfg else dev_pred(best_cfg)
devBEST = devRaw.copy()
if best_calib in ('C1', 'C2'):
    ir = IsotonicRegression(out_of_bounds='clip').fit(best_raw[:, 1], obs)
    devBEST[:, 1] = ir.predict(devBEST[:, 1])
    devBEST = np.sort(np.maximum(devBEST, 0), 1).astype(np.float32)
elif best_calib == 'C3':
    devBEST = apply_site(devBEST, site_factor(devBEST[:, 1], stE_arr, obsE, datesE.tolist()))
DEV = {'LIVE': np.sort(np.maximum(srvE_cm, 0), 1).astype(np.float32),
       'B0': devB0, 'F2': dev_pred({'feat': 'F2'}), 'S1': dev_pred({'feat': 'S1'}),
       'C3': devC3, 'BEST': devBEST}
trio = ['jackson-hole', 'aspen-snowmass', 'jay-peak']
subs = [('all', np.ones(len(SE), bool)), ('obs>=15', obsE >= 15),
        ('trio obs>=10', np.isin(stE_arr, trio) & (obsE >= 10))] + \
       [(s + ' obs>=10', (stE_arr == s) & (obsE >= 10)) for s in trio]
dev_res = {}
for sn, mask in subs:
    dev_res[sn] = {}
    for mn, pp in DEV.items():
        n = int(mask.sum())
        if n == 0 or obsE[mask].sum() <= 0:
            dev_res[sn][mn] = {'n': n, 'mae': float('nan'), 'capture': float('nan')}
        else:
            p50 = pp[mask, 1]
            dev_res[sn][mn] = {'n': n, 'mae': float(np.abs(p50 - obsE[mask]).mean()),
                               'capture': float(p50.sum() / obsE[mask].sum())}
print('done dev', flush=True)

# ---------------- reliability table (B0 CV) ----------------
bin_edges = [0, 1, 2.5, 5, 10, 15, 20, 30, 50, 100, 1e9]
rel = []
p50b = b0[:, 1]
for i in range(len(bin_edges) - 1):
    lo, hi = bin_edges[i], bin_edges[i + 1]
    m = (p50b >= lo) & (p50b < hi)
    rel.append({'bin': f'{lo:g}-{hi:g}' if hi < 1e9 else f'{lo:g}+', 'n': int(m.sum()),
                'mean_obs': float(obs[m].mean()) if m.any() else float('nan'),
                'mean_p50': float(p50b[m].mean()) if m.any() else float('nan')})

# ---------------- write results ----------------
res = {'rebuild': {'n': int(nrec), 'precip_corr': float(pcorr)},
       'cv': MET, 'best': {'desc': best_desc, 'cfg': best_cfg, 'calib': best_calib},
       'temporal': temporal, 'dev': dev_res, 'reliability': rel}
with open(os.path.join(OUT, 'results.json'), 'w') as fh:
    json.dump(res, fh, indent=1)


def f3(v):
    return 'nan' if v is None or (isinstance(v, float) and v != v) else f'{v:.3f}'


def fd(t):
    if not t:
        return '0.000 [0.000,0.000]'
    return f'{t[0]:+.3f} [{t[1]:+.3f},{t[2]:+.3f}]'


def mrow(nm, m, base=False):
    da, d15 = m.get('d_all', (0.0, 0.0, 0.0)), m.get('d_15', (0.0, 0.0, 0.0))
    return (f'{nm:7} {f3(m["mae_all"]):>7} {f3(m["mae15"]):>7} {f3(m["cap15"]):>6} '
            f'{f3(m["cap30"]):>6} {f3(m["fc15"]):>6} {m["n_fc15"]:>5} {f3(m["pod15"]):>6} '
            f'{f3(m["far15"]):>6} {f3(m["pinball"]):>7} {f3(m["coverage"]):>6} '
            f'{f3(m["dry_mean"]):>6} {fd(da):>23} {fd(d15):>23}')


hdr = (f'{"name":7} {"maeAll":>7} {"mae15":>7} {"cap15":>6} {"cap30":>6} {"fc15":>6} '
       f'{"nfc15":>5} {"pod15":>6} {"far15":>6} {"pinbal":>7} {"cover":>6} {"dry":>6} '
       f'{"dMaeAll [95% CI]":>23} {"dMae15 [95% CI]":>23}')
lines = []
lines.append(f'Rebuild check: n={nrec} corr(window precip, x[1])={pcorr:.4f} (target >0.97)')
lines.append('')
lines.append('=== Main station-CV results (B0 reference) ===')
lines.append(hdr)
order = ['LIVE', 'PHYS', 'B0'] + list(VAR.keys()) + ['C1', 'C2', 'C3', 'C3live', 'BEST']
for nm in order:
    lines.append(mrow(nm, MET[nm]))
lines.append('')
lines.append(best_desc)
lines.append('')
lines.append('=== Temporal split (train < 2024-07-01, test 2024-25 rows) ===')
lines.append(hdr)
for nm in ('B0', 'F2', 'S1', 'BEST'):
    lines.append(mrow(nm, temporal[nm]))
lines.append('')
lines.append('=== Dev resorts (cases < 2025-05-01, common rows with x & sf>0.3) ===')
for sn, mask in subs:
    lines.append(f'-- {sn} (n={dev_res[sn]["B0"]["n"]}) --')
    lines.append(f'{"model":7} {"n":>5} {"mae":>8} {"capture":>8}')
    for mn in DEV:
        d = dev_res[sn][mn]
        lines.append(f'{mn:7} {d["n"]:>5} {f3(d["mae"]):>8} {f3(d["capture"]):>8}')
    lines.append('')
lines.append('=== B0 reliability table (CV served p50 bins) ===')
lines.append(f'{"bin":>10} {"n":>6} {"mean_obs":>9} {"mean_p50":>9}')
for r in rel:
    lines.append(f'{r["bin"]:>10} {r["n"]:>6} {f3(r["mean_obs"]):>9} {f3(r["mean_p50"]):>9}')
lines.append('')
lines.append('Approximations/notes:')
lines.append('- Window rebuild uses raw multi-model mean precipitation (no warm-hour zeroing) because that matches x[1] (>0.97); the warm-hour mask in corpus.ts was fit-hour code.')
lines.append('- F1/F2 add physics/srv features divided by sf (matching train.py arr convention); rich features are per-model precip sums/std/min/max, max hourly mean, temp mean/min/max, precip-weighted temp, RH, wind, max gust, u/v, cloud, T700, freezing level, elev/lat/lon, day-of-year sin/cos.')
lines.append('- C2 median isotonic uses 20-quantile-binned medians followed by isotonic fit (sklearn isotonic is mean-based).')
lines.append('- C3 uses the same causal B0-based site factor for both B0 and LIVE (C3live); earliest rows per site have n=0 and factor=1.')
lines.append('- Dev-resort metrics use the common subset of cases with x non-null and sf>0.3 (needed by B0/F2/S1/C3/BEST); LIVE evaluated on same rows.')
lines.append('- Dev S1 causal priors use only prior dev-resort rows (no train-station labels cross-sites); early dev dates have n=0.')
lines.append('- WARNING: dev-resort S1 and C3 are not valid. The committed cases are a storm-heavy subset (74 of 175 days >= 15 cm),')
lines.append('  so a site factor built from them is biased upward. Only LIVE, B0 and F2 can be compared there.')
lines.append('- BEST was picked on the same cross-validation it is scored on. Treat it as optimistic.')
txt = '\n'.join(lines) + '\n'
open(os.path.join(OUT, 'results.txt'), 'w').write(txt)
print(txt)


