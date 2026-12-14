"""Play types vs integrity and danger: effects beyond ball movement, outcomes, teams, attackers and defenders."""
import glob, numpy as np, pandas as pd
from sklearn.linear_model import LinearRegression
from sklearn.metrics import roc_auc_score
W = "play_types/data"                                        # run from notebooks/
NICE = {"off_ball_run": "Off-the-ball run", "overlap": "Overlap", "underlap": "Underlap",
        "line_breaking_pass": "Line-breaking pass", "direct_long_pass": "Direct long pass",
        "defender_beating_carry": "Defender-beating carry", "cutback": "Cutback", "one_two": "1-2",
        "third_man_run": "Third-man run", "other": "Other"}
BASE_KIND = {"pass": "pass", "carry": "carry", "run": "run", "pattern": "pass"}   # patterns are compared with ordinary passes

def load():
    A = pd.read_csv(f"{W}/actions_out.csv.gz", low_memory=False)
    S = pd.concat([pd.read_csv(f) for f in glob.glob(f"{W}/scores_*.csv*")], ignore_index=True)
    S = S.drop_duplicates("aid")
    X = S.merge(A, on=["aid", "match"], suffixes=("", "_a"))
    X["dI"], X["dD"], X["dx"] = X.I_b - X.I_a, X.D_b - X.D_a, X.bx_b - X.bx_a
    return A, X

def adjust(X):
    """Integrity and danger depend on where the ball is: fit each change on ball movement among the 'other' actions of the same
    kind, and keep the part ball movement doesn't explain."""
    X = X.copy()
    for k in ["pass", "carry", "run"]:
        base = X[(X.kind == k) & (X.label == "other")].dropna(subset=["dI", "dD"])
        feats = lambda d: np.column_stack([d.bx_a, d.dx, d.bx_b ** 2, d.by_b.abs(), d.by_a.abs()])
        for v in ["dI", "dD"]:
            lr = LinearRegression().fit(feats(base), base[v])
            sel = (X.kind.map(BASE_KIND) == k) & X[v].notna()
            X.loc[sel, v + "_adj"] = X.loc[sel, v] - lr.predict(feats(X[sel]))
    return X

def boot_mean(d, col, B=1000, seed=0):
    """Mean with a 95% interval, resampling matches."""
    rng = np.random.default_rng(seed); ms = d.match.unique(); grp = {m: d[d.match == m][col].to_numpy() for m in ms}
    vals = [np.concatenate([grp[m] for m in rng.choice(ms, len(ms))]).mean() for _ in range(B)]
    return d[col].mean(), *np.nanpercentile(vals, [2.5, 97.5])

def effect_table(X):
    rows = []
    hiD = X[X.label == "other"].D_b.quantile(0.9); loI = X[X.label == "other"].I_b.quantile(0.1)
    for (k, lab), d in X.groupby(["kind", "label"]):
        db = d.dropna(subset=["dI_adj", "dD_adj"])
        mI = boot_mean(db, "dI_adj"); mD = boot_mean(db, "dD_adj")
        rows.append(dict(kind=k, play=NICE[lab], n=len(d), completed=d.completed.mean(), n_scored=len(db),
                         dI=db.dI.mean(), dI_adj=mI[0], dI_lo=mI[1], dI_hi=mI[2], dD=db.dD.mean(), dD_adj=mD[0], dD_lo=mD[1], dD_hi=mD[2],
                         high_danger=(db.D_b >= hiD).mean(), low_integrity=(db.I_b <= loI).mean(),
                         regain5=d.regain5.mean(), shot10=d.shot10.mean()))
    return pd.DataFrame(rows), hiD, loI

def signal_check(X):
    """Within each play type: integrity before the action vs the defence winning the ball back within 5 s,
    and danger after it vs a shot within 10 s (AUC; 0.5 = no information)."""
    rows = []
    for lab, d in X.groupby("label"):
        r = dict(play=NICE[lab])
        a = d.dropna(subset=["I_a"])
        if a.regain5.nunique() == 2: r.update(n_start=len(a), regain_auc=roc_auc_score(a.regain5, -a.I_a))
        b = d.dropna(subset=["D_b"])
        if b.shot10.nunique() == 2: r.update(n_end=len(b), shot_auc=roc_auc_score(b.shot10, b.D_b))
        rows.append(r)
    return pd.DataFrame(rows)

def names():
    p = pd.read_csv(f"{W}/players.csv"); return p.set_index("player_id").player_name

def team_table(X, hiD):
    """Per defending team and play type: how often the action ends with high danger, and the danger it adds beyond ball movement."""
    R = X[X.label != "other"].copy(); R["hi"] = R.D_b >= hiD
    league = R.groupby("label").agg(lg_hi=("hi", "mean"), lg_dD=("dD_adj", "mean"), lg_shot=("shot10", "mean"), lg_regain=("regain5", "mean"))
    T = R.groupby(["def_team", "label"]).agg(n=("hi", "size"), matches=("match", "nunique"), hi=("hi", "mean"), dD=("dD_adj", "mean"),
                                             dI=("dI_adj", "mean"), shot=("shot10", "mean"), regain=("regain5", "mean")).reset_index()
    return T.merge(league, left_on="label", right_index=True)

def positions():
    p = pd.read_csv(f"{W}/players.csv"); return p.set_index("player_id").position

def signal_beyond_location(X):
    """Cross-validated by match: does danger after the action add to ball location in predicting a shot within 10 s,
    and does integrity before it add to ball location in predicting a regain within 5 s?"""
    from sklearn.linear_model import LogisticRegression
    from sklearn.model_selection import GroupKFold
    def cv_auc(d, y, cols):
        p = np.zeros(len(d)); Xm = d[cols].to_numpy()
        for tr, te in GroupKFold(min(5, d.match.nunique())).split(Xm, d[y], d.match):
            p[te] = LogisticRegression(max_iter=1000).fit(Xm[tr], d[y].iloc[tr]).predict_proba(Xm[te])[:, 1]
        return roc_auc_score(d[y], p)
    rows = []
    for lab, d in [("all", X)] + list(X.groupby("label")):
        r = dict(play="All actions" if lab == "all" else NICE[lab])
        b = X.loc[d.index].dropna(subset=["D_b"]).copy(); b["ax"] = b.by_b.abs(); b["x2"] = b.bx_b ** 2
        if b.shot10.sum() >= 10 and b.match.nunique() >= 3:
            r.update(n_shot=int(b.shot10.sum()), shot_loc=cv_auc(b, "shot10", ["bx_b", "x2", "ax"]), shot_loc_D=cv_auc(b, "shot10", ["bx_b", "x2", "ax", "D_b"]))
        a = X.loc[d.index].dropna(subset=["I_a"]).copy(); a["ax"] = a.by_a.abs(); a["x2"] = a.bx_a ** 2
        if a.regain5.sum() >= 10 and a.match.nunique() >= 3:
            r.update(n_regain=int(a.regain5.sum()), regain_loc=cv_auc(a, "regain5", ["bx_a", "x2", "ax"]), regain_loc_I=cv_auc(a, "regain5", ["bx_a", "x2", "ax", "I_a"]))
        rows.append(r)
    return pd.DataFrame(rows)

def defender_table(X, team, hiD, nm, pos):
    """Danger attribution after each play-type action: how often each defender was the one who could have cut danger most,
    against the league rate for defenders in the same position."""
    R = X[(X.label != "other") & X.top_def.notna()].copy(); R["hi"] = R.D_b >= hiD
    R["pos"] = R.top_def.map(pos)
    # opportunities: actions faced by the defender's team in matches the defender appears in as a top defender at least once
    played = R.groupby("top_def").match.unique()
    faced = R.groupby(["def_team", "match"]).size()
    rows = []
    for pid, ms in played.items():
        t = R[R.top_def == pid].def_team.iat[0]
        n_faced = sum(faced.get((t, m), 0) for m in ms)
        d = R[R.top_def == pid]
        rows.append(dict(player_id=pid, name=nm.get(pid), team=t, pos=pos.get(pid), matches=len(ms), faced=n_faced, top=len(d),
                         share=len(d) / n_faced, hi=d.hi.sum(), cut=d.top_cut.sum()))
    D = pd.DataFrame(rows)
    D["pos_share"] = D.groupby("pos").apply(lambda g: g.top.sum() / g.faced.sum()).reindex(D.pos).to_numpy()
    D["vs_pos"] = D.share / D.pos_share
    return D[D.team == team].sort_values("cut", ascending=False)

SHAPES = ["compact", "mixed", "stretched"]
SHAPE_NICE = {"compact": "Compact / supported", "mixed": "Mixed", "stretched": "Stretched / isolated"}

def add_shape(X):
    S = pd.read_csv(f"{W}/shape.csv.gz")
    return X.merge(S, on="aid", how="left").assign(shape=lambda d: d["shape"].fillna("unmeasured"))

def shape_table(X, hiD, team=None):
    """Per pattern and shape change: share of the pattern, integrity and danger change beyond ball movement, and outcomes.
    team: restrict to actions that team defended."""
    R = X[(X.label != "other") & X["shape"].isin(SHAPES)].copy(); R["hi"] = R.D_b >= hiD
    if team: R = R[R.def_team == team]
    T = R.groupby(["label", "shape"]).agg(n=("hi", "size"), dI_adj=("dI_adj", "mean"), dD_adj=("dD_adj", "mean"),
                                         high_danger=("hi", "mean"), shot10=("shot10", "mean"), regain5=("regain5", "mean")).reset_index()
    T["share"] = T.n / T.groupby("label").n.transform("sum")
    return T


def summarise_move_attribution(path=None):
    """One row per pattern action from the per-defender move-window results: the defender with the largest positive cut.
    Ties are broken by the higher player id, as in the scouting app (max over (cut, player) pairs)."""
    D = pd.concat([pd.read_csv(f) for f in glob.glob(f"{path or W}/move_attr_*.csv.gz")], ignore_index=True).dropna(subset=["player_id"])
    D = D.dropna(subset=["cut_move"])
    top = D.sort_values(["cut_move", "player_id"], ascending=False).groupby("aid").head(1)
    top = top[top.cut_move > 0]
    return top.assign(window_s=(top.move_end - top.move_start) / 10)[["aid", "move_start", "move_end", "window_s", "player_id", "cut_move"]] \
              .rename(columns={"player_id": "mv_top_def", "cut_move": "mv_top_cut"})

def set_attribution(X, method="move"):
    """Choose which danger attribution fills top_def / top_cut.
    'move': the scouting app's move-window method; defender-beating carries (no reviewed take-on frame) keep the 1 s method.
    '1s':   the original 1 s look-back at the pattern's last frame (kept so we can revert)."""
    X = X.copy()
    X["top_def_1s"], X["top_cut_1s"] = X.top_def, X.top_cut
    if method == "1s":
        X["attribution"] = "1s"
        return X
    M = summarise_move_attribution()
    X = X.drop(columns=[c for c in M.columns if c != "aid" and c in X]).merge(M, on="aid", how="left")
    pattern = X.label != "other"
    carry = X.label == "defender_beating_carry"
    X.loc[pattern & ~carry, "top_def"] = X.loc[pattern & ~carry, "mv_top_def"]
    X.loc[pattern & ~carry, "top_cut"] = X.loc[pattern & ~carry, "mv_top_cut"]
    X["attribution"] = np.where(carry, "1s", np.where(pattern, "move", ""))
    return X
