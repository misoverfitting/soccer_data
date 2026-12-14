"""Move-window danger attribution (the scouting app's method) next to the 1 s method, scored at the same end frames.

Run from notebooks/:  python play_types/move_attribution.py <part> <n_parts>
Writes play_types/data/move_attr_<part>.csv.gz: one row per (pattern action, outfield defender).

Move-window method ("From reach to attribution", Opposition Scout methodology):
  start frame and end frame from the pattern's markers; t = (end - start) / 10 s.
  Each defender's reachable endpoints: a disc centred at p0 + v0 t with radius 0.5 a_max t^2, within v_max t of p0,
  inside the pitch with a 0.5 m inset (p0, v0 from the start frame). Re-score end-frame danger with that defender alone
  moved: a coarse grid of about nine steps across the disc, refined near the three lowest-danger candidates, with the
  actual endpoint as a baseline. Cut = actual danger - lowest danger found.
1 s method: identical search, but from the defender's state 1 s before the end frame (t = 1).
Defender-beating carries have no reviewed take-on frames, so they are scored with the 1 s method only.
"""
import os, sys, time
import numpy as np, pandas as pd

sys.path.insert(0, "attribution_wip")
from load_model import g
exec(open("attribution_wip/attr_core.py").read(), g)
FPS = 10

def markers(action, events):
    """Start and end frames per the methodology table (cutbacks start at the linked run; carries have none)."""
    first, last = int(action.frame_a), int(action.frame_b)
    if action.label == "cutback":
        if action.event_id not in events.index:
            return None
        option = events.loc[action.event_id]
        run_id = option.associated_off_ball_run_event_id
        if pd.isna(run_id) or run_id not in events.index:
            return None
        run = events.loc[run_id]
        if (run.event_type != "off_ball_run" or run.player_id != option.player_id
                or run.period != option.period or not run.frame_start <= first):
            return None
        first = int(run.frame_start)
    if action.label == "defender_beating_carry":
        return None
    return first, last

def best_cut(danger, actual, defender, origin, xy, elapsed):
    cand = g["reachable_spots"](origin, xy, elapsed, n_across=9)
    ranked = sorted((v, i) for i, pos in enumerate(cand) if np.isfinite(v := danger(defender, pos)))
    if not ranked:
        return np.nan
    best = cand[[i for _, i in ranked[:3]]]
    fine = g["reachable_spots"](origin, xy, elapsed, n_across=9, around=best)[1:]
    low = min([actual, ranked[0][0], *(danger(defender, p) for p in fine)])
    return actual - low

def main(part, nparts):
    A = pd.read_csv("play_types/data/actions_out.csv.gz", low_memory=False)
    A = A[A.label != "other"].sort_values(["match", "frame_a", "aid"])
    out_path = f"play_types/data/move_attr_{part}.csv.gz"
    rows = pd.read_csv(out_path).to_dict("records") if os.path.exists(out_path) else []
    done = {r["match"] for r in rows}; t0 = time.time()
    for m_ in sorted(A.match.unique())[part::nparts]:
        if m_ in done:
            continue
        g["use_match"](str(m_))
        events = g["events"].drop_duplicates("event_id").set_index("event_id")
        ph = pd.read_csv(f"../data/matches/{m_}/{m_}_phases_of_play.csv")
        pp = g["pp"]; starts = pp.frame_start.to_numpy(); holders = pp.player_id.to_numpy()

        def state(F, r):
            st, ball = g["frame_state"](int(F), r.team_id, r.attacking_side)
            if ball is None or st is None or not len(st) or not st.attacking.any() or (~st.attacking).any() == False:
                return st, ball, None
            i = np.searchsorted(starts, F, side="right") - 1
            return st, ball, g["Moment"](st, ball, holders[i] if i >= 0 else None)

        for r in A[A.match == m_].itertuples():
            per = ph[ph.period == r.period]; lo, hi = int(per.frame_start.min()), int(per.frame_end.max())
            mk = markers(r, events)
            end = int(r.frame_b)
            if mk is not None and not (lo <= mk[0] <= mk[1] <= hi and mk[0] < mk[1]):
                mk = None
            try:
                st_end, ball_end, m = state(end, r)
                if m is None:
                    continue
                st_1s, _, _ = state(end - FPS, r)
                st_mv, _, _ = state(mk[0], r) if mk else (None, None, None)
                _, ball_2s, _ = state(end + 2 * FPS, r)
            except Exception as ex:
                rows.append(dict(aid=r.aid, match=m_, err=str(ex)[:60])); continue
            danger = g["FastDanger"](m); actual = danger()
            if not np.isfinite(actual):
                continue
            b2 = ball_2s if ball_2s is not None else (np.nan, np.nan)
            for d in m.movable:
                pid = m.st.player_id.iloc[d]; xy = m.st.loc[d, ["x", "y"]].to_numpy(float)
                rec = dict(aid=r.aid, match=m_, label=r.label, player_id=int(pid), x=xy[0], y=xy[1], D=actual,
                           ball_x=ball_end[0], ball_y=ball_end[1], b2x=b2[0], b2y=b2[1],
                           move_start=mk[0] if mk else np.nan, move_end=mk[1] if mk else np.nan)
                o1 = st_1s[st_1s.player_id == pid] if st_1s is not None and len(st_1s) else []
                rec["cut_1s"] = best_cut(danger, actual, d, o1, xy, 1.0) if len(o1) else np.nan
                if mk:
                    om = st_mv[st_mv.player_id == pid] if st_mv is not None and len(st_mv) else []
                    rec["cut_move"] = best_cut(danger, actual, d, om, xy, (mk[1] - mk[0]) / FPS) if len(om) else np.nan
                rows.append(rec)
        pd.DataFrame(rows).to_csv(out_path, index=False)
        print(m_, len(rows), round(time.time() - t0), flush=True)

if __name__ == "__main__":
    main(int(sys.argv[1]), int(sys.argv[2]))
