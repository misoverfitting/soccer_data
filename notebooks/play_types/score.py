"""Integrity (v3) and danger (two runners, 3 s) at the start (a) and end (b) of each action, and danger attribution at (b)."""
# Run from notebooks/:  python play_types/score.py <part> <n_parts>   (each part takes a share of the matches)
import os, sys, time
import numpy as np, pandas as pd
sys.path.insert(0, "attribution_wip")
from load_model import g                                    # the integrity notebook's model, Sections 1-6 and 8b-8f
exec(open("attribution_wip/attr_core.py").read(), g)
part, nparts = int(sys.argv[1]), int(sys.argv[2])
A = pd.read_csv("play_types/data/actions.csv.gz", low_memory=False)
rel = A[A.label != "not_relevant"]
nr = A[A.label == "not_relevant"]
base = pd.concat([nr[nr.kind == k].sample(min((nr.kind == k).sum(), 4000), random_state=3) for k in ["pass", "carry", "run"]])
A = pd.concat([rel, base])
matches = sorted(A.match.unique())[part::nparts]
OUT = f"play_types/data/scores_{part}.csv"
out = pd.read_csv(OUT).to_dict("records") if os.path.exists(OUT) else []
done = {r["match"] for r in out}; t0 = time.time()
for m_ in matches:
    if m_ in done: continue
    g["use_match"](str(m_)); pp_ = g["pp"]; fs = pp_.frame_start.to_numpy(); pid = pp_.player_id.to_numpy()
    def holder(F):
        i = np.searchsorted(fs, F, side="right") - 1
        return pid[i] if i >= 0 else None
    for r in A[A.match == m_].itertuples():
        rec = dict(match=m_, event_id=r.event_id, kind=r.kind, label=r.label)
        for tag, F in [("a", r.frame_a), ("b", r.frame_b)]:
            if pd.isna(F):
                continue
            F = int(F)
            try:
                s, b = g["frame_state"](F, r.team_id, r.attacking_side)
                if b is None or len(s) == 0:
                    continue
                m = g["Moment"](s, b, holder(F)); fd = g["FastDanger"](m)
                rec[f"I_{tag}"] = m.I0; rec[f"D_{tag}"] = float(fd()); rec[f"bx_{tag}"] = b[0]; rec[f"by_{tag}"] = b[1]
                if tag == "b" and r.label != "not_relevant":
                    try:
                        sp, _ = g["frame_state"](F - 10, r.team_id, r.attacking_side)
                        if sp is not None and len(sp) and "player_id" in sp:
                            at = pd.DataFrame(g["attribute_moment"](m, sp, 1.0))
                            if len(at):
                                top = at.sort_values("missed_D", ascending=False).iloc[0]
                                rec.update(top_def=top.player_id, top_cut=top.missed_D,
                                           top_I=at.sort_values("missed_I", ascending=False).iloc[0].player_id,
                                           top_Igain=at.missed_I.max())
                    except Exception as ex:
                        rec["attr_err"] = str(ex)[:60]
            except Exception as ex:
                rec[f"err_{tag}"] = str(ex)[:60]
        out.append(rec)
    print(m_, len(out), round(time.time() - t0), flush=True)
    pd.DataFrame(out).to_csv(f"play_types/data/scores_{part}.csv", index=False)
