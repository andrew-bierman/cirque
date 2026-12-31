"""Reviewer checks: fold-seed robustness, shuffled-feature placebo, train/resort feature skew, resort intervals.

Development data only (date < 2025-05-01). Output is in review.txt."""
import datetime
import numpy as np, lightgbm as lgb
import data

ST = data.load_stations()
fit, _ = data.log_maps(ST)
R = data.load_corpus()
assert max(r['date'] for r in R) < '2025-05-01' and not any(r['set'] == 'test' for r in R)
C = data.load_cases()
T = [r for r in R if r['set'] == 'train']
EV = [r for r in R if r['set'] == 'eval']
data.attach_train_rich(T, ST, fit)
data.attach_eval_rich(EV, C)
S, x, _, obs, sf, srv, ph = data.arr(T)
EV = [r for r in EV if 'rich' in r]
SE, xE, _, obsE, sfE, srvE, phE = data.arr(EV)
rich = np.array([r['rich'] for r in S]); richE = np.array([r['rich'] for r in SE])
F2 = np.hstack([x, ph, srv, rich]); F2E = np.hstack([xE, phE, srvE, richE])
ph_cm, phE_cm = ph * sf[:, None], phE * sfE[:, None]
print('train rows', len(S), 'resort rows', len(SE), 'max dates', max(r['date'] for r in S), max(r['date'] for r in SE))
print('overlap train/eval ids', set(r['st'] for r in S) & set(r['st'] for r in SE))

# 1. feature skew train vs resorts
print('\nfeature           train_mean  resort_mean  train_zero  resort_zero')
for i, n in enumerate(data.RICH_NAMES):
    print(f'{n:22}{rich[:, i].mean():10.2f}{richE[:, i].mean():12.2f}{(rich[:, i] == 0).mean():11.2f}{(richE[:, i] == 0).mean():12.2f}')

P = dict(num_leaves=8, min_data_in_leaf=60, learning_rate=0.03, feature_fraction=0.7, bagging_fraction=0.7,
         bagging_freq=1, num_threads=3, verbose=-1, objective='regression')


def fitpred(Xtr, ytr, Xte, seeds=2):
    ds = lgb.Dataset(Xtr, ytr, free_raw_data=False)
    return np.mean([lgb.train({**P, 'seed': s}, ds, 250).predict(Xte) for s in range(seeds)], 0)


def serve(q, xx, phc, s):
    w = np.clip((xx[:, 1] - 0.5) / 1.5, 0, 1)
    return np.maximum(phc[:, 1] + (q * s - phc[:, 1]) * w, 0)


week = np.array([datetime.date.fromisoformat(r['date']).toordinal() // 7 for r in S])
stn = np.array([r['st'] for r in S])


def cv(X, sseed, wseed):
    order = sorted(set(stn)); np.random.default_rng(sseed).shuffle(order)
    sfold = np.array([{s: i % 4 for i, s in enumerate(order)}[s] for s in stn])
    block = np.random.default_rng(wseed).integers(0, 4, week.max() + 1)[week]
    out = np.zeros(len(S))
    for i in range(4):
        for j in range(4):
            tr, te = (sfold != i) & (block != j), (sfold == i) & (block == j)
            out[te] = serve(fitpred(X[tr], (obs / sf)[tr], X[te]), x[te], ph_cm[te], sf[te])
    return out


def ci(diff, groups, keep, reps=2000, seed=0):
    g = np.unique(groups)
    sums = np.array([diff[(groups == w) & keep].sum() for w in g])
    cnt = np.array([((groups == w) & keep).sum() for w in g])
    d = np.random.default_rng(seed).integers(0, len(g), (reps, len(g)))
    b = sums[d].sum(1) / np.maximum(cnt[d].sum(1), 1)
    return sums.sum() / max(cnt.sum(), 1), np.percentile(b, 2.5), np.percentile(b, 97.5)


# 2. fold-seed robustness of F2 vs B0 (station + week holdout)
print('\nfold seeds (station, week): B0 mae/mae15 | F2 mae/mae15 | d_all CI | d_15 CI | median-abs-err B0, F2')
big = obs >= 15
for ss, ws in ((0, 1), (11, 12), (21, 22), (31, 32)):
    b0, f2 = cv(x, ss, ws), cv(F2, ss, ws)
    d = np.abs(f2 - obs) - np.abs(b0 - obs)
    a, b = ci(d, week, np.ones(len(obs), bool)), ci(d, week, big)
    print(f'({ss},{ws}) {np.abs(b0-obs).mean():.3f}/{np.abs(b0-obs)[big].mean():.2f} | {np.abs(f2-obs).mean():.3f}/{np.abs(f2-obs)[big].mean():.2f}'
          f' | {a[0]:+.3f} [{a[1]:+.3f},{a[2]:+.3f}] | {b[0]:+.2f} [{b[1]:+.2f},{b[2]:+.2f}]'
          f' | {np.median(np.abs(b0-obs)):.2f}, {np.median(np.abs(f2-obs)):.2f}', flush=True)

# 3. placebo: rich features shuffled across rows (should give no gain)
perm = np.random.default_rng(5).permutation(len(S))
pl = cv(np.hstack([x, ph, srv, rich[perm]]), 0, 1); b0 = cv(x, 0, 1)
print(f'\nplacebo (shuffled rich) mae {np.abs(pl-obs).mean():.3f} mae15 {np.abs(pl-obs)[big].mean():.2f} vs B0 {np.abs(b0-obs).mean():.3f} {np.abs(b0-obs)[big].mean():.2f}')

# 4. resorts: paired intervals, resampling dates
pb = serve(fitpred(x, obs / sf, xE, 4), xE, phE_cm, sfE)
pf = serve(fitpred(F2, obs / sf, F2E, 4), xE, phE_cm, sfE)
live = srvE[:, 1] * sfE
stE = np.array([r['st'] for r in SE]); dE = np.array([r['date'] for r in SE])
trio = np.isin(stE, ['jackson-hole', 'aspen-snowmass', 'jay-peak'])
print('\nresorts: subset n | live, B0, F2 mae | capture live, B0, F2 | F2-B0 [CI] | F2-live [CI] | B0-live [CI]')
for nm, m in (('all', np.ones(len(SE), bool)), ('obs>=15', obsE >= 15), ('trio obs>=10', trio & (obsE >= 10)),
              ('non-trio obs>=10', ~trio & (obsE >= 10))):
    e = lambda p: np.abs(p - obsE)
    c1, c2, c3 = ci(e(pf) - e(pb), dE, m), ci(e(pf) - e(live), dE, m), ci(e(pb) - e(live), dE, m)
    print(f'{nm:17} {m.sum():4d} | {e(live)[m].mean():.2f} {e(pb)[m].mean():.2f} {e(pf)[m].mean():.2f} | '
          f'{live[m].sum()/obsE[m].sum():.2f} {pb[m].sum()/obsE[m].sum():.2f} {pf[m].sum()/obsE[m].sum():.2f} | '
          f'{c1[0]:+.2f} [{c1[1]:+.2f},{c1[2]:+.2f}] | {c2[0]:+.2f} [{c2[1]:+.2f},{c2[2]:+.2f}] | {c3[0]:+.2f} [{c3[1]:+.2f},{c3[2]:+.2f}]')
