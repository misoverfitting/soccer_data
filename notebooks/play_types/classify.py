"""Classify open-play actions into nine attacking patterns (definitions v2), from SkillCorner dynamic events.
Run from notebooks/. One row per pattern occurrence; an event can belong to more than one pattern."""
import glob
import numpy as np, pandas as pd

DATA = "../data/matches"
FORWARDS = {"CF", "LF", "RF", "LW", "RW", "LM", "RM"}          # central forward, wide forward, winger, wide midfielder
LABELS = ["off_ball_run", "overlap", "underlap", "line_breaking_pass", "direct_long_pass",
          "defender_beating_carry", "cutback", "one_two", "third_man_run"]
GOAL_AREA_HALF_W = 9.16

def load_events():
    out = []
    for f in sorted(glob.glob(f"{DATA}/*/*_dynamic_events.csv")):
        e = pd.read_csv(f, low_memory=False); e["match"] = int(f.split("/")[-2]); out.append(e)
    e = pd.concat(out, ignore_index=True)
    for c in [c for c in e.columns if c == "event_id" or (c.endswith("_event_id") and "type" not in c)]:
        e[c] = e[c].map(_id)                                  # ids are text in some files and numbers in others
    return e

def _id(x):
    if pd.isna(x): return np.nan
    s = str(x); return s[:-2] if s.endswith(".0") else s

def _angle(dx, dy):
    return np.degrees(np.arctan2(np.abs(dy), dx))

def classify(e):
    e = e[e.team_in_possession_phase_type != "set_play"]
    pp = e[e.event_type == "player_possession"].sort_values(["match", "frame_start"]).reset_index(drop=True)
    runs = e[e.event_type == "off_ball_run"].copy()
    po = e[e.event_type == "passing_option"].copy()
    eng = e[e.event_type == "on_ball_engagement"]
    # next possession (any team) after each possession, for receptions
    for c in ["event_id", "frame_start", "team_id", "player_id", "phase_index", "x_start", "end_type", "frame_end", "x_end"]:
        pp["next_" + c] = pp.groupby("match")[c].shift(-1)
    pp["completed"] = (pp.pass_outcome == "successful") & (pp.next_team_id == pp.team_id)
    dx, dy = pp.player_targeted_x_pass - pp.x_end, pp.player_targeted_y_pass - pp.y_end
    pp["pass_len"], pp["pass_ang"] = np.hypot(dx, dy), _angle(dx, dy)
    beaten3 = eng[((eng.beaten_by_possession == True) | (eng.beaten_by_movement == True)) & (eng.interplayer_distance_min <= 3)]
    beaten3 = set(zip(beaten3.match, beaten3.associated_player_possession_event_id))
    near3 = eng[eng.interplayer_distance_min <= 3]
    near3 = set(zip(near3.match, near3.associated_player_possession_event_id))
    option_runs = set(zip(po.match, po.associated_off_ball_run_event_id.dropna()))
    rows = []

    def add(r, label, kind, fa, fb, completed, **extra):
        rows.append(dict(match=r.match, event_id=r.event_id, label=label, kind=kind, team_id=r.team_id, team_shortname=r.team_shortname,
                         player_id=r.player_id, player_name=r.player_name, player_position=r.player_position,
                         frame_a=fa, frame_b=fb, completed=completed, minute_start=r.minute_start, x_start=r.x_start, y_start=r.y_start,
                         attacking_side=r.attacking_side, phase=r.team_in_possession_phase_type, lead_to_shot=r.lead_to_shot, **extra))

    # ---- runs: off-the-ball run (behind), overlap, underlap; the runner must be a passing option ----
    runs["is_option"] = [(m, i) in option_runs for m, i in zip(runs.match, runs.event_id)]
    for r in runs[runs.is_option].itertuples():
        if r.event_subtype == "behind" and r.x_end > r.x_start and (r.break_defensive_line == True or r.delta_to_last_defensive_line_end <= 0):
            add(r, "off_ball_run", "run", r.frame_start, r.frame_end, bool(r.received))
        elif r.event_subtype in ("overlap", "underlap"):
            add(r, r.event_subtype, "run", r.frame_start, r.frame_end, bool(r.received))

    # ---- passes ----
    P = pp[pp.end_type == "pass"]
    for r in P.itertuples():
        same_phase = r.completed and r.next_phase_index == r.phase_index
        reached = same_phase and r.next_player_id == r.player_targeted_id
        if reached and r.pass_ang <= 67.5 and r.pass_len > 0 and r.furthest_line_break_type == "through":
            add(r, "line_breaking_pass", "pass", r.frame_end, r.next_frame_start, True)
        if (r.third_start == "defensive_third" and r.pass_len >= 30 and r.pass_ang <= 45
                and r.player_targeted_position in FORWARDS and pd.notna(r.player_targeted_x_pass)):
            ok = r.pass_outcome == "successful"
            add(r, "direct_long_pass", "pass", r.frame_end, r.next_frame_start if (ok and r.completed) else np.nan, bool(ok))

    # ---- carries that beat a defender within 3 m ----
    for r in pp[(pp.carry == True) & (pp.x_end > pp.x_start)].itertuples():
        if (r.match, r.event_id) in beaten3:
            add(r, "defender_beating_carry", "carry", r.frame_start, r.frame_end, r.end_type != "possession_loss")

    # ---- cutback options: carrier wide and deep near goal, a teammate >= 2 m behind, more central, still advanced ----
    c = po[(po.player_in_possession_x_start >= 36) & (po.player_in_possession_y_start.abs() >= GOAL_AREA_HALF_W)
           & (po.x_start <= po.player_in_possession_x_start - 2) & (po.x_start >= 30)
           & (po.y_start.abs() < po.player_in_possession_y_start.abs())].sort_values(["match", "frame_start"])
    ppi = pp.set_index(["match", "event_id"])
    for (m, poss), g in c.groupby(["match", "associated_player_possession_event_id"]):
        first = g.iloc[0]; clip = g[g.frame_start <= first.frame_start + 10]
        if (m, poss) not in ppi.index:
            continue
        carrier = ppi.loc[(m, poss)]
        passed = carrier.end_type == "pass" and carrier.completed and carrier.next_player_id in set(clip.player_id)
        r = carrier.copy(); r["match"], r["event_id"] = m, poss
        add(r, "cutback", "pattern", first.frame_start, carrier.next_frame_start if passed else carrier.frame_end, bool(passed),
            n_options=len(clip), played=bool(passed))

    # ---- 1-2 and third-man run: sequences of three possessions in the same phase ----
    runs_by = {k: g for k, g in runs.groupby(["match", "player_id"])}
    for m, g in pp.groupby("match"):
        g = g.reset_index(drop=True)
        for i in range(len(g) - 2):
            A, B, C = g.iloc[i], g.iloc[i + 1], g.iloc[i + 2]
            if not (A.team_id == B.team_id == C.team_id and A.phase_index == B.phase_index == C.phase_index):
                continue
            if not (A.end_type == "pass" and A.completed and B.end_type == "pass" and B.completed and C.start_type == "pass_reception"):
                continue
            quick = (B.frame_end - B.frame_start) <= 30
            if not quick:
                continue
            pr = runs_by.get((m, C.player_id))
            if C.player_id == A.player_id:                                   # 1-2: A -> B -> A
                if pr is not None and C.x_start > A.x_end:
                    gg = pr[(pr.give_and_go == True) & (pr.frame_end >= A.frame_end - 10) & (pr.frame_start <= C.frame_start + 5)]
                    if len(gg):
                        add(A, "one_two", "pattern", A.frame_end, C.frame_start, True)
            elif len({A.player_id, B.player_id, C.player_id}) == 3:          # third man: A -> B -> C
                fwd = B.pass_ang <= 67.5 if pd.notna(B.pass_ang) else False
                broke = pd.notna(A.furthest_line_break) or pd.notna(B.furthest_line_break)
                pressed = (m, A.event_id) in near3
                if fwd and broke and pressed and pr is not None:
                    rr = pr[(pr.received == True) & (pr.x_end > pr.x_start) & (pr.speed_avg >= 16)
                            & (pr.frame_start <= B.frame_end) & (pr.frame_end >= B.frame_start - 10)]
                    if len(rr):
                        add(A, "third_man_run", "pattern", A.frame_end, C.frame_start, True, third_man=C.player_name)

    R = pd.DataFrame(rows)
    # the 'other' baseline: passes, carries and runs that belong to no pattern
    used = set(zip(R.match, R.event_id))
    def other(df, kind, fa, fb, comp):
        d = df[[(m, i) not in used for m, i in zip(df.match, df.event_id)]]
        return pd.DataFrame(dict(match=d.match, event_id=d.event_id, label="other", kind=kind, team_id=d.team_id, team_shortname=d.team_shortname,
                                 player_id=d.player_id, player_name=d.player_name, player_position=d.player_position, frame_a=fa(d), frame_b=fb(d),
                                 completed=comp(d), minute_start=d.minute_start, x_start=d.x_start, y_start=d.y_start,
                                 attacking_side=d.attacking_side, phase=d.team_in_possession_phase_type, lead_to_shot=d.lead_to_shot))
    O = pd.concat([
        other(P, "pass", lambda d: d.frame_end, lambda d: np.where(d.completed, d.next_frame_start, np.nan), lambda d: d.completed),
        other(pp[pp.carry == True], "carry", lambda d: d.frame_start, lambda d: d.frame_end, lambda d: d.end_type != "possession_loss"),
        other(runs, "run", lambda d: d.frame_start, lambda d: d.frame_end, lambda d: d.received == True)])
    A = pd.concat([R, O], ignore_index=True)
    teams = e.groupby("match").team_id.unique()
    names = e.drop_duplicates("team_id").set_index("team_id").team_shortname
    A["def_team_id"] = [next(t for t in teams[m] if t != tm) for m, tm in zip(A.match, A.team_id)]
    A["def_team"] = A.def_team_id.map(names)
    A["aid"] = np.arange(len(A))
    return A

if __name__ == "__main__":
    A = classify(load_events())
    A.to_csv("play_types/data/actions.csv.gz", index=False)
    print(pd.crosstab(A.label, A.kind, margins=True))
