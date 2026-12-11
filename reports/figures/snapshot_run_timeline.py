"""One point per option-snapshot run: tickers ok against run time, coloured by trigger.
Reads data/live/options/*/*_log.csv; run: python3 snapshot_run_timeline.py"""
from pathlib import Path
import matplotlib.dates as mdates
import matplotlib.pyplot as plt
import pandas as pd

CUT = "2026-12-11"  # runs after the report data cut (reports through December 10) are left out
here = Path(__file__).resolve().parent
root = here.parents[1]
logs = pd.concat(pd.read_csv(f, usecols=["run_id", "trigger", "status"]) for f in sorted(root.glob("data/live/options/*/*_log.csv")))
logs = logs[logs["run_id"] < CUT]
runs = logs.groupby("run_id").agg(trigger=("trigger", "first"), ok=("status", lambda s: int((s == "ok").sum()))).reset_index()
runs["t"] = pd.to_datetime(runs["run_id"], format="%Y-%m-%dT%H%M%SZ")
runs = runs.sort_values("t")
good = runs[runs["ok"] > 0]; bad = runs[runs["ok"] == 0]
last_good, first_fix = good[good["t"] < "2026-11-25"]["t"].max(), good[good["t"] > "2026-11-25"]["t"].min()
print(len(runs), len(good), len(bad), last_good, first_fix)

STYLE = {"schedule": ("#0072B2", "o", "Scheduled (cron)"), "push": ("#E69F00", "s", "Push"),
         "workflow_dispatch": ("#009E73", "D", "Manual dispatch")}
plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10.5})
fig, ax = plt.subplots(figsize=(7.4, 4.6), facecolor="white")
ax.axvspan(last_good, first_fix, color="#D55E00", alpha=0.08, lw=0)
for trig, (c, mk, lab) in STYLE.items():
    r = runs[runs["trigger"] == trig]
    ax.scatter(r["t"], r["ok"], s=48, color=c, marker=mk, edgecolor="white", linewidth=0.8, label=f"{lab} ({len(r)})", zorder=3)
ax.set_ylim(-8, 135); ax.set_ylabel("Tickers collected ok (of 112)", fontsize=10.5)
ax.axhline(110, color="#999", lw=0.8, ls=":")
ax.text(runs["t"].min() + pd.Timedelta(days=0.5), 119, "110 ok per good run (EA HTTP 403, WBD no options)", fontsize=9, color="#444", va="bottom")
ax.annotate(f"Last good run\n{last_good:%b %-d %H:%M}Z", (last_good, 110), (last_good - pd.Timedelta(days=5.5), 62),
            arrowprops=dict(arrowstyle="-", color="#555"), fontsize=9.5, ha="center")
ax.annotate(f"Fix merged, first good run\n{first_fix:%b %-d %H:%M}Z", (first_fix, 110), (first_fix - pd.Timedelta(days=4.0), 62),
            arrowprops=dict(arrowstyle="-", color="#555"), fontsize=9.5, ha="center")
ax.text(last_good + (first_fix - last_good) / 2, 30, f"{len(bad)} runs, all 112 tickers HTTP 403\n(173-byte empty chain files, green runs)",
        ha="center", fontsize=9.5, color="#222")
ax.xaxis.set_major_locator(mdates.DayLocator(interval=5)); ax.xaxis.set_major_formatter(mdates.DateFormatter("%b %-d"))
ax.set_xlabel("Run time (UTC), 2026", fontsize=10.5)
ax.tick_params(labelsize=9.5)
ax.set_title(f"Option-snapshot runs: {len(good)} usable, {len(bad)} empty, and a 16-day silent gap", loc="left", fontweight="bold", fontsize=11.5)
ax.legend(loc="center left", bbox_to_anchor=(0.0, 0.30), frameon=False, fontsize=9.5)
ax.grid(axis="y", color="#e8e8e8", lw=0.6); ax.set_axisbelow(True)
for s in ("top", "right"):
    ax.spines[s].set_visible(False)
fig.savefig(here / "snapshot_run_timeline.png", dpi=200, bbox_inches="tight", facecolor="white")
