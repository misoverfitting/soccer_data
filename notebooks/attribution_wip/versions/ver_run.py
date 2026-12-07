"""Integrity, D1 and D3 for every cached moment under each model version (v0, v2, v3)."""
import sys, time
exec(open("/home/claude/work8d/base.py").read())
which = sys.argv[1]
FITTED, DEFAULT, VM, CARRY = dict(g["SETTINGS"]), dict(g["DEFAULT_SETTINGS"]), g["VALUE_MODEL"], g["CARRY"]
def use(settings, value_model, carry):
    for k, v in settings.items(): g[k] = v
    g["K_LOGIT"] = np.pi / (np.sqrt(3) * settings["SIGMA"]); g["VALUE_MODEL"] = value_model; g["CARRY"] = carry
VERS = [("v0", DEFAULT, None, None), ("v2", FITTED, VM, None), ("v3", FITTED, VM, CARRY)]
C, V = g["CELLS"], g["V_flat"]
st_ = pd.read_csv(ROOT / f"notebooks/fitted/integrity_states_{which}_v4.csv")
rows = []; t0 = time.time(); n = 0
for m_, grp in st_.groupby("match"):
    g["use_match"](str(m_)); pe = g["pp"].set_index("event_id")
    for r in grp.itertuples():
        ev = pe.loc[r.event_id]; s, b = g["frame_state"](int(ev.frame_end), ev.team_id, ev.attacking_side)
        if b is None: b = np.array([ev.x_end, ev.y_end])
        Z = C[:, 0] >= b[0] - 5; out = {"match": m_, "event_id": r.event_id}
        for nm, se, vm, ca in VERS:
            use(se, vm, ca); pc = g["pitch_control"](s, b, carrier_id=ev.player_id)
            out[f"I_{nm}"] = float((V[Z] * (1 - pc["p_any"].ravel()[Z])).sum() / V[Z].sum())
            out[f"D1_{nm}"] = g["free_attacker_danger"](s, b, pc)["free_ctx_1s"]
            out[f"D3_{nm}"] = g["danger_ext"](s, b, pc)["free_top2_3s"]
        use(FITTED, VM, CARRY); rows.append(out); n += 1
    print(m_, n, round(time.time() - t0), flush=True)
pd.DataFrame(rows).to_csv(f"/home/claude/work_ver/ver_{which}.csv", index=False); print("done")
