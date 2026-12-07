import json, numpy as np, matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
S = json.load(open("ver_scores.json"))
plt.rcParams.update({"axes.spines.top": False, "axes.spines.right": False, "font.size": 10})
fig, (a1, a2) = plt.subplots(1, 2, figsize=(12.5, 4.4), gridspec_kw={"width_ratios": [1, 1.15]})
# integrity: AUC for winning the next action / regain within 5 s
labs = ["ball location\nonly", "old tile\nscore", "integrity\nv0", "integrity\nv2", "integrity\nv3"]
keys = ["location only", "old tile score", "v0", "v2", "v3"]
x = np.arange(len(keys)); w = 0.36
for j, (y, col, nm) in enumerate([("regain_now", "#1a9850", "defence wins the next action"), ("regain5", "#a6d96a", "regain within 5 s")]):
    v = np.array([S["integrity"][k][y] for k in keys])
    a1.bar(x + (j - 0.5) * w, v[:, 0] - 0.5, w, bottom=0.5, color=col, label=nm)
    a1.errorbar(x + (j - 0.5) * w, v[:, 0], yerr=[v[:, 0] - v[:, 1], v[:, 2] - v[:, 0]], fmt="none", ecolor="#333", lw=1, capsize=2)
    if j == 0:
        for xi, vi in zip(x, v[:, 0]): a1.text(xi - 0.5 * w, vi + 0.012, f"{vi:.3f}", ha="center", fontsize=8.5)
a1.set_xticks(x); a1.set_xticklabels(labs); a1.set_ylim(0.45, 0.72); a1.axhline(0.5, c="#999", lw=0.8)
a1.set_ylabel("held-out AUC (with ball location)"); a1.legend(frameon=False, fontsize=8.5, loc="upper left")
a1.set_title("Integrity predicts the defence winning the ball back;\nthe model version hardly matters", fontsize=10.5)
# danger: rho with peak EPV over the next 2 / 4 actions
dk = [("D1 v0", "1 runner, 1 s\nv0"), ("D1 v3", "1 runner, 1 s\nv3"), ("D3 v0", "2 runners, 3 s\nv0"), ("D3 v3", "2 runners, 3 s\nv3")]
x = np.arange(len(dk))
for j, (y, col, nm) in enumerate([("next2", "#b2182b", "next 2 actions"), ("next4", "#f4a582", "next 4 actions")]):
    v = np.array([S["danger"][k][y] for k, _ in dk])
    a2.bar(x + (j - 0.5) * w, v[:, 0], w, color=col, label=f"peak EPV over the {nm}, if kept")
    a2.errorbar(x + (j - 0.5) * w, v[:, 0], yerr=[v[:, 0] - v[:, 1], v[:, 2] - v[:, 0]], fmt="none", ecolor="#333", lw=1, capsize=2)
    for xi, vi in zip(x, v[:, 0]): a2.text(xi + (j - 0.5) * w, vi + 0.012, f"{vi:.3f}", ha="center", fontsize=8.5)
a2.set_xticks(x); a2.set_xticklabels([l for _, l in dk]); a2.set_ylim(0, 0.3)
a2.set_ylabel("held-out ρ beyond ball location"); a2.legend(frameon=False, fontsize=8.5, loc="upper left")
a2.set_title("Danger roughly doubles with the fitted model,\nand again by looking 3 s ahead at two runners", fontsize=10.5)
fig.text(0.5, -0.02, "5 held-out matches, 4,700 moments · bars show 95% bootstrap intervals · v2 and v3 give identical danger (carries don't change who is free)",
         ha="center", fontsize=8.5, color="#555")
plt.tight_layout(); fig.savefig("version_comparison.png", dpi=150, bbox_inches="tight")
