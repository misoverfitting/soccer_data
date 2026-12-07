import numpy as np, pandas as pd, json
import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
from scipy.stats import spearmanr
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
KEY = ["match", "event_id"]
V = pd.concat([pd.read_csv(f"ver_{w}.csv").assign(split=w) for w in ["train", "test"]])
T = pd.concat([pd.read_csv("/home/claude/work8d/tr5.csv").assign(split="train"), pd.read_csv("/home/claude/work8d/te5.csv").assign(split="test")])
T = T[KEY + ["v_ball_loc", "survives2", "peak_next2", "survives4", "peak_next4", "old_I", "protc_ballgoal_V"]]
R = pd.read_csv("/home/claude/work8d/recov.csv").drop(columns="split")
D = V.merge(T, on=KEY).merge(R, on=KEY, how="left")
assert np.allclose(D.I_v3, D.protc_ballgoal_V, atol=1e-9)
D["regain_now"] = ((D.regain == 1) & (D.actions_before == 0)).astype(float); D.loc[D.regain.isna(), "regain_now"] = np.nan
D["regain5"] = ((D.regain == 1) & (D.t_change <= 5)).astype(float); D.loc[D.regain.isna(), "regain5"] = np.nan
tr, te = D[D.split == "train"], D[D.split == "test"]
Xl = lambda d, cs: np.column_stack([np.log(d.v_ball_loc), np.log(d.v_ball_loc) ** 2] + [d[c] for c in cs])
def auc_ci(y, cs, n=400, seed=1):
    f, t = tr.dropna(subset=[y]), te.dropna(subset=[y])
    m = LogisticRegression(max_iter=3000).fit(Xl(f, cs), f[y]); p = m.predict_proba(Xl(t, cs))[:, 1]; yy = t[y].to_numpy()
    r = np.random.default_rng(seed); bs = [roc_auc_score(yy[i], p[i]) for i in (r.integers(0, len(yy), len(yy)) for _ in range(n))]
    return roc_auc_score(yy, p), np.percentile(bs, 2.5), np.percentile(bs, 97.5)
def resid(d, cols):
    lv = np.log(d.v_ball_loc.to_numpy()); X = np.column_stack([np.ones(len(d)), lv, lv ** 2])
    return [d[c].to_numpy(float) - X @ np.linalg.lstsq(X, d[c].to_numpy(float), rcond=None)[0] for c in cols]
def rho(d, s, t):
    d = d.dropna(subset=[s, t]); a, b = resid(d, [s, t]); return spearmanr(a, b).statistic
def rho_ci(d, s, t, n=300, seed=2):
    r = np.random.default_rng(seed); bs = [rho(d.iloc[r.integers(0, len(d), len(d))], s, t) for _ in range(n)]
    return rho(d, s, t), np.percentile(bs, 2.5), np.percentile(bs, 97.5)
out = {"integrity": {}, "danger": {}}
base = {y: auc_ci(y, []) for y in ["regain_now", "regain5"]}
out["integrity"]["location only"] = {y: base[y] for y in base}
for nm, col in [("old tile score", "old_I"), ("v0", "I_v0"), ("v2", "I_v2"), ("v3", "I_v3")]:
    out["integrity"][nm] = {y: auc_ci(y, [col]) for y in ["regain_now", "regain5"]}
s2, s4 = te[te.survives2 == 1], te[te.survives4 == 1]
for v in ["v0", "v2", "v3"]:
    for k in ["D1", "D3"]:
        c = f"{k}_{v}"
        out["danger"][f"{k} {v}"] = {"next2": rho_ci(s2, c, "peak_next2"), "next4": rho_ci(s4, c, "peak_next4"),
                                     "overlap": rho(te.assign(neg=-te[f"I_{v}"]), c, "neg")}
print("v2 vs v3 danger identical:", np.allclose(D.D3_v2, D.D3_v3), np.allclose(D.D1_v2, D.D1_v3))
json.dump(out, open("ver_scores.json", "w"), indent=1, default=float)
for sec in out:
    for k, v in out[sec].items(): print(sec, k, {a: tuple(round(x, 3) for x in (b if isinstance(b, tuple) else (b,))) for a, b in v.items()})
# per-version mean values (scale) and correlation between versions
print("means:", D[[f"{s}_{v}" for s in ["I", "D1", "D3"] for v in ["v0", "v2", "v3"]]].mean().round(3).to_dict())
print("ρ I v0–v2", round(spearmanr(te.I_v0, te.I_v2).statistic, 3), "| v2–v3", round(spearmanr(te.I_v2, te.I_v3).statistic, 3),
      "| D3 v0–v3", round(spearmanr(te.D3_v0, te.D3_v3).statistic, 3), "| D1–D3 (v3)", round(spearmanr(te.D1_v3, te.D3_v3).statistic, 3))
D.to_csv("D_ver.csv", index=False)
