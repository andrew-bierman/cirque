"""Leakage check: folds that hold out stations AND weeks, so neighbours in the same storm are never seen."""
import datetime
import lightgbm as lgb
import numpy as np
import data

st_list, fit = data.load_stations(), None
fit, _ = data.log_maps(st_list)
T = [r for r in data.load_corpus() if r["set"] == "train"]
assert max(r["date"] for r in T) < data.CUT
data.attach_train_rich(T, st_list, fit)
S, x, _, obs, sf, srv, ph = data.arr(T)
ph_cm, live = ph * sf[:, None], srv * sf[:, None]
rich = np.array([r["rich"] for r in S])
F2 = np.hstack([x, ph, srv, rich])
geo = [data.RICH_NAMES.index(n) for n in ("elev", "lat", "lon", "doy_sin", "doy_cos")]
NOGEO = np.hstack([x, ph, srv, np.delete(rich, geo, axis=1)])

order = sorted({r["st"] for r in T})
np.random.default_rng(0).shuffle(order)
station = np.array([next(i for i in range(4) if r["st"] in order[i::4]) for r in S])
week = np.array([datetime.date.fromisoformat(r["date"]).toordinal() // 7 for r in S])
block = np.random.default_rng(1).integers(0, 4, week.max() + 1)[week]


def run(X, weight=None):
    out = np.zeros((len(S), 3))
    for i in range(4):
        for j in range(4):
            tr, te = (station != i) & (block != j), (station == i) & (block == j)
            ds = lgb.Dataset(X[tr], (obs / sf)[tr], weight=None if weight is None else weight[tr],
                             free_raw_data=False)
            q = []
            for a in (0.1, 0.5, 0.9):
                p = dict(num_leaves=8, min_data_in_leaf=60, learning_rate=0.03, feature_fraction=0.7,
                         bagging_fraction=0.7, bagging_freq=1, num_threads=2, verbose=-1,
                         objective="regression" if a == 0.5 else "quantile", alpha=a)
                q.append(np.mean([lgb.train({**p, "seed": s}, ds, 250).predict(X[te]) for s in range(2)], 0))
            w = np.clip((x[te, 1] - 0.5) / 1.5, 0, 1)[:, None]
            served = ph_cm[te] + (np.stack(q, 1) * sf[te, None] - ph_cm[te]) * w
            out[te] = np.sort(np.maximum(served, 0), 1)
    return out[:, 1]


def show(name, p, base=None):
    big, fc = obs >= 15, p >= 15
    line = (f"{name:12} mae {np.abs(p - obs).mean():.3f}  mae15 {np.abs(p - obs)[big].mean():.2f}  "
            f"cap15 {p[big].sum() / obs[big].sum():.3f}  fc15 {p[fc].sum() / obs[fc].sum():.3f} (n={fc.sum()})")
    if base is not None:
        diff = np.abs(p - obs) - np.abs(base - obs)
        weeks = np.unique(week)
        rng = np.random.default_rng(0)
        parts = {w: diff[week == w] for w in weeks}
        for label, keep in (("mae", np.ones(len(obs), bool)), ("mae15", big)):
            sums = np.array([diff[(week == w) & keep].sum() for w in weeks])
            counts = np.array([((week == w) & keep).sum() for w in weeks])
            draws = rng.integers(0, len(weeks), (2000, len(weeks)))
            boot = sums[draws].sum(1) / np.maximum(counts[draws].sum(1), 1)
            line += f"  d_{label} [{np.percentile(boot, 2.5):+.2f},{np.percentile(boot, 97.5):+.2f}]"
    print(line, flush=True)


print(f"rows {len(S)}; folds hold out 1/4 of stations and 1/4 of weeks; intervals resample whole weeks")
show("LIVE", live[:, 1])
b0 = run(x)
show("B0", b0)
show("F2", run(F2), b0)
show("F2 no-geo", run(NOGEO), b0)
show("W1 weighted", run(x, 1 + np.minimum(obs, 30) / 10), b0)
show("F2+W1", run(F2, 1 + np.minimum(obs, 30) / 10), b0)
