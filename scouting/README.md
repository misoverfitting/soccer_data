# Opposition Scout

The standalone report covers 13 A-League Men teams in the 20-match 2024/25 sample. It uses the nine open-play attacking patterns ported from the viewer in PR #30 and reuses the ball-movement adjustment and defender attribution from `notebooks/play_types/analyse.py`. The scope is opposition defence. Each report describes the patterns a team faced.

## Run locally

From the repository root, run `node scouting/server.mjs` and open [localhost:3000](http://localhost:3000). The team picker loads the precomputed bundle once. Team switches, deep links such as `/?team=auckland-fc`, and pattern drill-downs all use that bundle.

## Deploy as a separate Railway service

1. Push the feature branch to the GitHub repository connected to Railway.
2. In Railway, add an empty service to your project. In that service's settings, set **Root Directory** to `/scouting`, connect the GitHub repository under **Source**, and select the feature branch. Railway detects the Dockerfile in the service root. Leave build and start command overrides blank. [Railway monorepo setup](https://docs.railway.com/deployments/monorepo)
3. Set the **Healthcheck Path** to `/health` and deploy. The server listens on `0.0.0.0` and Railway's injected `PORT`. The image contains the static report bundle and requires no database or data credentials. [Railway healthchecks](https://docs.railway.com/deployments/healthchecks)
4. In **Settings → Networking → Public Networking**, choose **Generate Domain**. Open the domain, select Auckland FC, and check that an **Explore pattern** button opens the matching comparison. [Railway public domains](https://docs.railway.com/deployments/monorepo#3-generate-public-domains)

## Refresh the reports

After updating the source caches under `notebooks/play_types/data`, run these commands from the repository root:

```sh
python3 -m pip install numpy==2.3.1 pandas==2.3.0 scikit-learn==1.9.1 scipy nbformat mplsoccer
cd notebooks
python3 -X utf8 play_types/move_windows.py
python3 -X utf8 play_types/dashboard_epv.py
cd ..
python3 scouting/build_reports.py
```

Commit the updated `scouting/public/reports.json` and redeploy. If the source competition or season changes, update the metadata in `build_reports.py` before generating. The snapshot includes an input fingerprint. It contains aggregate results and defender names from the player lookup. The Docker image ships only the public bundle and the web server.

The in-app methodology explains the denominators and sample minimums. Shape splits from PR #32 are outside this snapshot. The cached attribution data supports player-level video leads without inferring a weak side from a player's nominal position.

The move-window generator uses the same tracking inputs and three-second danger model as the notebook. It searches reachable positions from each defender's move-start position and velocity. At the end frame it compares actual danger to the lowest danger found by moving the defender alone. Cutbacks with a missing or late run link are excluded from attribution. To include defender-beating carries, add reviewed take-on frames in \`notebooks/play_types/data/take_ons.csv\` with columns \`match,event_id,frame\`. The carry window ends 20 frames after the annotated frame. Annotations use the carrier possession's event ID.

Commit the generated move attribution cache and the tracking replay JSON together with the refreshed report bundle. Example replays use SkillCorner's out-of-possession phase tags for the defensive shape timeline. The dashboard shows when an example lacks a valid move window.

The report builder measures regains within ten seconds of a tagged action ending in the same half. Adjusted EPV uses the contextual ball value at the benchmark start and end frames and the same ball-movement baseline as danger and integrity. If replay files already exist, run the EPV script with --tracks-only to refresh source-rate replay positions and match pitch dimensions while preserving chart samples. Solid ball markers represent detections. Hollow markers represent in-pitch estimates. The replay marks detected balls beyond the boundary and suppresses unverified out-of-pitch estimates.
