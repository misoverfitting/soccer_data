"""Export contextual EPV at the report benchmark frames.

Run with Python UTF-8 mode from notebooks/. The optional replay refresh keeps
existing charts and replaces the player coordinates with filtered tracks.
"""
import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from move_windows import DATA, FPS, REPLAYS, g, replay_ball, replay_pitch, replay_players


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh-replay-tracks", action="store_true")
    parser.add_argument("--tracks-only", action="store_true", help="Refresh existing replays without rebuilding EPV.")
    args = parser.parse_args()
    windows = None
    if args.refresh_replay_tracks or args.tracks_only:
        windows = pd.concat([pd.read_csv(path) for path in sorted(DATA.glob("move_attribution_*.csv.gz"))]
                            ).set_index("aid")
    actions = pd.read_csv(DATA / "actions_out.csv.gz", low_memory=False)
    scored = pd.concat([pd.read_csv(path, usecols=["aid", "match"])
                        for path in sorted(DATA.glob("scores_*.csv*"))]).drop_duplicates()
    actions = actions.merge(scored, on=["aid", "match"], validate="one_to_one")
    if args.tracks_only:
        actions = actions[actions.aid.map(lambda aid: (REPLAYS / f"{aid}.json").is_file())]
    results = []
    for match, group in actions.groupby("match"):
        g["use_match"](str(match))
        cache = {}
        pitch = replay_pitch()
        phases = pd.read_csv(Path("../data/matches") / str(match) / f"{match}_phases_of_play.csv")
        lower = phases.groupby("period").frame_start.min()
        for row in group.itertuples():
            if not args.tracks_only:
                values = []
                for frame in [row.frame_a, row.frame_b]:
                    key = (row.team_id, row.attacking_side, frame)
                    if pd.isna(frame):
                        values.append(np.nan)
                        continue
                    if key not in cache:
                        players, _ = g["get_frame"](int(frame))
                        value = np.nan
                        if any(pid in g["pid_team"] for pid in players):
                            state, ball = g["frame_state"](int(frame), row.team_id, row.attacking_side)
                            if ball is not None and np.isfinite(ball).all() and (~state.attacking).any():
                                value = g["ball_value"](state, ball, g["facing_from_motion"](state, ball))
                        cache[key] = value if np.isfinite(value) else np.nan
                    values.append(cache[key])
                results.append((row.aid, row.match, *values))
            path = REPLAYS / f"{row.aid}.json"
            if windows is not None and path.is_file():
                clip = json.loads(path.read_text(encoding="utf8"))
                # The first sample starts one second before the move, or at the period boundary.
                first = int(row.frame_a)
                if clip["exactWindow"] and row.label in {"cutback", "defender_beating_carry"}:
                    first = int(windows.loc[row.aid, "move_start"])
                origin = clip.get("sourceStart", max(int(lower[row.period]), first - FPS))
                old_frames = {round(frame["t"] * FPS): frame for frame in clip["frames"]}
                frame_numbers = list(range(origin, origin + max(old_frames) + 1))
                flip = -1 if row.attacking_side == "right_to_left" else 1
                relevant = phases[(phases.period == row.period) & (phases.team_in_possession_id == row.team_id)]
                clip.update(pitch=pitch, sourceStart=origin, frames=[])
                for frame, visible in zip(frame_numbers, replay_players(frame_numbers, flip, row.team_id, pitch)):
                    offset = frame - origin
                    current = relevant[(relevant.frame_start <= frame) & (frame <= relevant.frame_end)]
                    shape = None if current.empty else current.iloc[-1].team_out_of_possession_phase_type
                    sample = dict(t=offset / FPS, shape=shape if pd.notna(shape) else None, players=visible,
                                  **replay_ball(frame, flip))
                    old = old_frames.get(offset, {})
                    if "scores" in old:
                        sample["scores"] = old["scores"]
                    clip["frames"].append(sample)
                temporary = path.with_suffix(".tmp")
                temporary.write_text(json.dumps(clip, separators=(",", ":"), allow_nan=False), encoding="utf8")
                temporary.replace(path)
        print(match, len(results), flush=True)
    if args.tracks_only:
        return
    destination = DATA / "dashboard_epv.csv.gz"
    temporary = destination.with_suffix(".tmp")
    pd.DataFrame(results, columns=["aid", "match", "EPV_a", "EPV_b"]).to_csv(
        temporary, index=False, compression={"method": "gzip", "mtime": 0})
    temporary.replace(destination)


if __name__ == "__main__":
    main()
