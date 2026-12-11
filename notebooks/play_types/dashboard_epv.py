"""Export contextual EPV at the report benchmark frames.

Run with Python UTF-8 mode from notebooks/. The optional replay refresh keeps
existing charts and replaces the player coordinates with filtered tracks.
"""
import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from move_windows import DATA, FPS, REPLAYS, g, replay_players


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh-replay-tracks", action="store_true")
    args = parser.parse_args()
    windows = None
    if args.refresh_replay_tracks:
        windows = pd.concat([pd.read_csv(path) for path in sorted(DATA.glob("move_attribution_*.csv.gz"))]
                            ).set_index("aid")
    actions = pd.read_csv(DATA / "actions_out.csv.gz", low_memory=False)
    scored = pd.concat([pd.read_csv(path, usecols=["aid", "match"])
                        for path in sorted(DATA.glob("scores_*.csv*"))]).drop_duplicates()
    actions = actions.merge(scored, on=["aid", "match"], validate="one_to_one")
    results = []
    for match, group in actions.groupby("match"):
        g["use_match"](str(match))
        cache = {}
        phases = pd.read_csv(Path("../data/matches") / str(match) / f"{match}_phases_of_play.csv")
        lower = phases.groupby("period").frame_start.min()
        for row in group.itertuples():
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
                origin = max(int(lower[row.period]), first - FPS)
                frame_numbers = [origin + round(frame["t"] * FPS) for frame in clip["frames"]]
                flip = -1 if row.attacking_side == "right_to_left" else 1
                for frame, visible in zip(clip["frames"], replay_players(frame_numbers, flip, row.team_id)):
                    frame["players"] = visible
                temporary = path.with_suffix(".tmp")
                temporary.write_text(json.dumps(clip, separators=(",", ":"), allow_nan=False), encoding="utf8")
                temporary.replace(path)
        print(match, len(results), flush=True)
    destination = DATA / "dashboard_epv.csv.gz"
    temporary = destination.with_suffix(".tmp")
    pd.DataFrame(results, columns=["aid", "match", "EPV_a", "EPV_b"]).to_csv(
        temporary, index=False, compression={"method": "gzip", "mtime": 0})
    temporary.replace(destination)


if __name__ == "__main__":
    main()
