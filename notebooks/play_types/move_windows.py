"""Score the scouting move windows and export synchronized tracking replays.

Run from notebooks/. Optional take_ons.csv columns: match, event_id, frame.
The frame is the manually reviewed instant the carrier beats the defender.
"""
import argparse
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, "attribution_wip")
from load_model import g

exec(Path("attribution_wip/attr_core.py").read_text(encoding="utf-8"), g)
DATA = Path("play_types/data")
REPLAYS = Path("../scouting/public/examples")
FPS = 10


def window(action, events, take_ons):
    first, last = int(action.frame_a), int(action.frame_b)
    if action.label == "cutback":
        option = events.loc[action.event_id]
        run_id = option.associated_off_ball_run_event_id
        if run_id not in events.index:
            return None
        run = events.loc[run_id]
        if (run.event_type != "off_ball_run" or run.player_id != option.player_id
                or run.period != option.period or not run.frame_start <= first):
            return None
        first = int(run.frame_start)
    if action.label == "defender_beating_carry":
        first = take_ons.get((action.match, action.event_id))
        if first is None or not action.frame_a <= first <= action.frame_b:
            return None
        last = first + 2 * FPS
    return first, last


def replay_pitch():
    return dict(length=g["match"]["pitch_length"], width=g["match"]["pitch_width"])


def replay_ball(frame, flip):
    _, ball = g["get_frame"](frame)
    if ball is None or not np.isfinite(ball).all():
        return dict(ball=None)
    raw = g["TRACK_LINES"]
    detected = json.loads(raw[frame])["ball_data"]["is_detected"] if raw is not None else None
    return dict(ball=[float(value * flip) for value in ball], ballDetected=detected)


def replay_players(frame_numbers, flip, team_id, pitch):
    """Hide off-pitch estimates and segments that imply implausible player speed."""
    half_length, half_width = pitch["length"] / 2, pitch["width"] / 2
    tracks = [{pid: (x, y) for pid, (x, y, _) in g["get_frame"](frame)[0].items()
               if pid in g["pid_team"] and abs(x) <= half_length and abs(y) <= half_width}
              for frame in frame_numbers]
    output = []
    for i, frame in enumerate(frame_numbers):
        visible = []
        for pid, (x, y) in tracks[i].items():
            for neighbor in (i - 1, i + 1):
                if 0 <= neighbor < len(tracks) and pid in tracks[neighbor]:
                    dx, dy = np.subtract(tracks[neighbor][pid], (x, y))
                    seconds = abs(frame_numbers[neighbor] - frame) / FPS
                    if np.hypot(dx, dy) <= 12 * seconds:
                        visible.append([round(x * flip, 2), round(y * flip, 2),
                                        g["pid_team"][pid] == team_id, pid])
                        break
        output.append(visible)
    return output


def score_match(match, actions, take_ons, examples):
    g["use_match"](str(match))
    pitch = replay_pitch()
    events = g["events"].drop_duplicates("event_id").set_index("event_id")
    phases = pd.read_csv(Path("../data/matches") / str(match) / f"{match}_phases_of_play.csv")
    possessions = g["pp"]
    starts = possessions.frame_start.to_numpy()
    holders = possessions.player_id.to_numpy()
    results = []
    for action in actions.itertuples():
        period = phases[phases.period == action.period]
        lower, upper = int(period.frame_start.min()), int(period.frame_end.max())
        markers = window(action, events, take_ons)
        result = dict(aid=action.aid, match=match)
        metrics = {}

        def state(frame):
            players, _ = g["get_frame"](frame)
            if not any(pid in g["pid_team"] for pid in players):
                return pd.DataFrame(), None, None
            st, ball = g["frame_state"](frame, action.team_id, action.attacking_side)
            moment = None
            if ball is not None and len(st) and st.attacking.any() and (~st.attacking).any():
                index = np.searchsorted(starts, frame, side="right") - 1
                moment = g["Moment"](st, ball, holders[index] if index >= 0 else None)
            return st, ball, moment

        def measured(frame):
            if frame not in metrics:
                _, _, moment = state(frame)
                values = None if moment is None else [g["FastDanger"](moment)(), moment.I0]
                metrics[frame] = [round(float(v), 6) for v in values] if values is not None and np.isfinite(values).all() else None
            return metrics[frame]

        if markers and lower <= markers[0] <= markers[1] <= upper:
            first, last = markers
            result.update(move_start=first, move_end=last)
            before, _, _ = state(first)
            _, _, end = state(last)
            if end is not None and len(before) and first < last:
                danger = g["FastDanger"](end)
                actual = danger()
                improvements = []
                for defender in end.movable:
                    player = end.st.player_id.iloc[defender]
                    origin = before[before.player_id == player]
                    if origin.empty:
                        continue
                    xy = end.st.loc[defender, ["x", "y"]].to_numpy(float)
                    elapsed = (last - first) / FPS
                    candidates = g["reachable_spots"](origin, xy, elapsed, n_across=9)
                    ranked = sorted((value, i) for i, pos in enumerate(candidates)
                                    if np.isfinite(value := danger(defender, pos)))
                    if not ranked or not np.isfinite(actual):
                        continue
                    best = candidates[[i for _, i in ranked[:3]]]
                    fine = g["reachable_spots"](origin, xy, elapsed, n_across=9, around=best)[1:]
                    minimum = min([actual, ranked[0][0], *(danger(defender, pos) for pos in fine)])
                    improvements.append((actual - minimum, int(player)))
                if improvements and max(improvements)[0] > 0:
                    result["top_cut"], result["top_def"] = max(improvements)
        results.append(result)
        if action.aid not in examples:
            continue
        first, last = markers or (int(action.frame_a), int(action.frame_b))
        clip_start = max(lower, first - FPS)
        clip_end = min(upper, max(last + FPS, clip_start + 149))
        team_phases = period[period.team_in_possession_id == action.team_id]
        frames = []
        flip = -1 if action.attacking_side == "right_to_left" else 1
        frame_numbers = list(range(clip_start, clip_end + 1))
        for frame, visible in zip(frame_numbers, replay_players(frame_numbers, flip, action.team_id, pitch)):
            shape = team_phases[(team_phases.frame_start <= frame) & (frame <= team_phases.frame_end)]
            shape_name = None if shape.empty else shape.iloc[-1].team_out_of_possession_phase_type
            frames.append(dict(
                t=round((frame - clip_start) / FPS, 2),
                players=visible,
                shape=shape_name if pd.notna(shape_name) else None,
                **replay_ball(frame, flip),
            ))
            if (frame - clip_start) % 2 == 0 or frame in (first, last):
                frames[-1]["scores"] = measured(frame)
        a, b = measured(first), measured(last)
        clip = dict(frames=frames, pitch=pitch, sourceStart=clip_start, attack=action.team_shortname, defense=action.def_team,
                    clock=action.time, exactWindow=markers is not None,
                    start=(first - clip_start) / FPS, end=(last - clip_start) / FPS,
                    change=[round(y - x, 6) for x, y in zip(a, b)] if markers and a and b else None)
        (REPLAYS / f"{action.aid}.json").write_text(json.dumps(clip, separators=(",", ":"), allow_nan=False),
                                                   encoding="utf-8")
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--part", type=int, default=0)
    parser.add_argument("--parts", type=int, default=1)
    args = parser.parse_args()
    if not 0 <= args.part < args.parts:
        parser.error("part must be between 0 and parts - 1")
    actions = pd.read_csv(DATA / "actions_out.csv.gz", low_memory=False)
    actions = actions[actions.label != "other"].sort_values(["match", "frame_a", "aid"])
    examples = set(actions.groupby(["def_team", "label"]).head(2).aid)
    annotations = DATA / "take_ons.csv"
    take_ons = {(r.match, r.event_id): int(r.frame)
                for r in pd.read_csv(annotations).itertuples()} if annotations.exists() else {}
    REPLAYS.mkdir(exist_ok=True)
    matches = sorted(actions.match.unique())[args.part::args.parts]
    for match in matches:
        results = score_match(match, actions[actions.match == match], take_ons, examples)
        destination = DATA / f"move_attribution_{match}.csv.gz"
        temporary = destination.with_suffix(".tmp")
        pd.DataFrame(results).to_csv(temporary, index=False, compression={"method": "gzip", "mtime": 0})
        temporary.replace(destination)
        print(match, len(results), flush=True)


if __name__ == "__main__":
    main()
