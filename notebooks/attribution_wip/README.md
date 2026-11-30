# Attribution (work in progress)

Exploratory code and results for attributing integrity and danger (D₃) to individual defenders; not yet in
`defensive_shape_integrity.ipynb`. Findings are written up in the project doc ("Version 6 work").

- `attr_core.py` — the engine, exec'd into the notebook's namespace (Sections 1–8f): `Moment` recomputes v3 integrity
  with one defender moved (cached everyone-else terms; matches a full recompute exactly), `FastDanger` does the same
  for D₃, `reachable_spots` gives the momentum disc (½·a·t² around p₀ + v₀·t, capped by top speed), and
  `attribute_moment` returns per defender: missed integrity (best gain with D₃ not rising) and the D₃ drop available.
- `run_attr.py <train|test> <lookback s> [sample]` — runs it for the cached 8b states.
- `extras.py` — ball position 1 s / 2 s later and period, for the checks.
- `checks.py` — does blame point to where the ball goes next (within-moment, beyond closeness now); split-half reliability.
- `attr_{train,test}_1s.csv.gz` — results at a 1 s look-back (one row per outfield defender per moment).
