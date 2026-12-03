"""Classify every open-play action (passes, carries, off-ball runs) in the SkillCorner dynamic events into eight play types."""
import glob, json
import numpy as np, pandas as pd

DATA = "../data/matches"                                  # run from notebooks/
WINGERS = {"LW", "RW", "LM", "RM"}
FULLBACKS = {"LB", "RB", "LWB", "RWB"}
FORWARDS = {"CF", "LF", "RF", "LW", "RW", "LM", "RM"}
DEF_MID = {"LCB", "RCB", "CB", "LB", "RB", "LWB", "RWB", "LDM", "RDM", "DM", "LCM", "RCM", "CM", "AM", "LM", "RM"}
FWD_RUNS = {"run_ahead_of_the_ball", "behind", "pulling_wide", "pulling_half_space", "cross_receiver", "overlap", "underlap"}
LABELS = ["winger_wide_run", "direct_long_pass", "fullback_overlap", "fullback_inverted_run",
          "line_breaking_pass", "carry_beats_defender", "cutback", "third_man_run"]

def load_events():
    out = []
    for f in sorted(glob.glob(f"{DATA}/*/*_dynamic_events.csv")):
        e = pd.read_csv(f, low_memory=False); e["match"] = int(f.split("/")[-2]); out.append(e)
    return pd.concat(out, ignore_index=True)

def classify(e):
    e = e[e.team_in_possession_phase_type != "set_play"]                       # open play only
    pp = e[e.event_type == "player_possession"].sort_values(["match", "frame_start"]).copy()
    runs = e[e.event_type == "off_ball_run"].copy()
    eng = e[e.event_type == "on_ball_engagement"]
    rows = []

    # ---- passes (player possessions that end in a pass) ----
    P = pp[pp.end_type == "pass"].copy()
    nxt = pp.groupby("match")[["event_id", "frame_start", "team_id", "player_id"]].shift(-1)
    P["next_id"], P["next_frame"], P["next_team"], P["next_player"] = (nxt.loc[P.index, c] for c in nxt.columns)
    P["completed"] = P.pass_outcome == "successful"
    # pass geometry from the release point to the intended receiver: SkillCorner only fills range/direction for completed passes
    dx, dy = P.player_targeted_x_pass - P.x_end, P.player_targeted_y_pass - P.y_end
    P["pass_len"] = np.hypot(dx, dy); P["pass_fwd"] = (dx > 0) & (np.degrees(np.arctan2(dy.abs(), dx)) <= 45)
    direct = (P.third_start == "defensive_third") & P.pass_fwd & (P.pass_len >= 30) & P.player_targeted_position.isin(FORWARDS)
    lbp = P.player_position.isin(DEF_MID) & P.furthest_line_break.isin(["second_last", "last"]) & (P.furthest_line_break_type == "through")
    tx, ty = P.player_targeted_x_pass, P.player_targeted_y_pass
    cut = (P.x_start >= 40) & (P.y_start.abs() >= 6) & (tx <= P.x_start - 2) & (tx >= 36) & (ty.abs() <= 11) & (P.high_pass != True)
    P["label"] = np.select([cut, direct, lbp], ["cutback", "direct_long_pass", "line_breaking_pass"], "not_relevant")
    P["also_lbp"] = lbp
    P["kind"] = "pass"; P["frame_a"] = P.frame_end
    P["frame_b"] = np.where(P.completed, P.next_frame, np.nan)                  # reception by a teammate
    rows.append(P)

    # ---- carries ----
    C = pp[pp.carry == True].copy()
    beat = eng[(eng.beaten_by_possession == True) | (eng.beaten_by_movement == True)]
    beaten = set(zip(beat.match, beat.associated_player_possession_event_id))
    C["n_beaten_eng"] = [(m, i) in beaten for m, i in zip(C.match, C.event_id)]
    C["label"] = np.where((C.n_opponents_overtaken >= 1) | C.n_beaten_eng, "carry_beats_defender", "not_relevant")
    C["kind"] = "carry"; C["frame_a"] = C.frame_start; C["frame_b"] = C.frame_end; C["completed"] = ~C.end_type.isin(["possession_loss"])
    rows.append(C)

    # ---- off-ball runs ----
    R = runs.copy()
    # third-man run: C runs, then receives from B, who received from A (A != C) and held it briefly; C started before B received
    third = np.zeros(len(R), bool)
    ppi = pp.set_index(["match", "event_id"])
    for k, r in enumerate(R.itertuples()):
        if not r.received or r.event_subtype not in FWD_RUNS:
            continue
        g = pp[(pp.match == r.match) & (pp.team_id == r.team_id)]
        rec = g[(g.player_id == r.player_id) & (g.frame_start >= r.frame_start) & (g.frame_start <= r.frame_end + 20)]
        if rec.empty or rec.iloc[0].start_type != "pass_reception":
            continue
        i = g.index.get_loc(rec.index[0])
        if i < 2:
            continue
        B, A = g.iloc[i - 1], g.iloc[i - 2]
        if (B.start_type == "pass_reception" and A.end_type == "pass" and A.player_id != r.player_id
                and B.player_id != r.player_id and (B.frame_end - B.frame_start) <= 30 and r.frame_start <= B.frame_start + 5):
            third[k] = True
    R["third_man"] = third
    wide_run = R.player_position.isin(WINGERS) & R.channel_start.str.startswith("wide") & R.event_subtype.isin(FWD_RUNS)
    overlap = R.player_position.isin(FULLBACKS) & (R.event_subtype == "overlap") & (R.third_end == "attacking_third")
    carrier_wide = R.player_in_possession_position.isin(WINGERS) & R.player_in_possession_channel_start.str.startswith("wide", na=False)
    inverted = R.player_position.isin(FULLBACKS) & carrier_wide & (
        (R.event_subtype == "underlap") |
        (R.event_subtype.isin(FWD_RUNS - {"overlap"}) & R.channel_end.isin(["half_space_left", "half_space_right", "center"])))
    R["label"] = np.select([R.third_man, inverted, overlap, wide_run],
                           ["third_man_run", "fullback_inverted_run", "fullback_overlap", "winger_wide_run"], "not_relevant")
    R["kind"] = "run"; R["frame_a"] = R.frame_start; R["frame_b"] = R.frame_end; R["completed"] = R.received
    rows.append(R)

    keep = ["match", "event_id", "kind", "label", "team_id", "team_shortname", "player_id", "player_name", "player_position",
            "player_targeted_id", "player_targeted_name", "player_in_possession_id", "event_subtype", "frame_a", "frame_b", "completed",
            "minute_start", "x_start", "y_start", "x_end", "y_end", "third_start", "channel_start", "lead_to_shot", "lead_to_goal",
            "team_in_possession_phase_type", "also_lbp", "next_team", "furthest_line_break", "n_opponents_overtaken",
            "associated_player_possession_event_id", "frame_start", "frame_end", "attacking_side", "pass_len"]
    A = pd.concat([r.reindex(columns=keep) for r in rows], ignore_index=True)
    teams = e.groupby("match").team_id.unique()
    names = e.drop_duplicates("team_id").set_index("team_id").team_shortname
    A["def_team_id"] = [next(t for t in teams[m] if t != tm) for m, tm in zip(A.match, A.team_id)]
    A["def_team"] = A.def_team_id.map(names)
    return A

if __name__ == "__main__":
    A = classify(load_events())
    A.to_csv("play_types/data/actions.csv.gz", index=False)
    print(pd.crosstab(A.label, A.kind, margins=True))
