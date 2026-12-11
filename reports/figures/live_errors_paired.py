"""Live pilot: |error| of B0, the frozen model and the options-implied move for the scored reports, plus straddle P&L.
Reads reports/tables/live_events.csv (status == 'scored'); run: python3 live_errors_paired.py"""
from pathlib import Path
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from matplotlib.lines import Line2D
from matplotlib.patches import Patch

here = Path(__file__).resolve().parent
d = pd.read_csv(here.parent / "tables" / "live_events.csv")
d = d[d["status"] == "scored"].copy()
scores = pd.read_csv(here.parent / "tables" / "live_scores.csv")
pvals = scores[(scores["metric"] == "ttest_abs_error") & (scores["group"] == "all")]["p"]
for m in ("B0", "v0", "implied"):
    d[f"err_{m}"] = (d[m] - d["realized"]).abs() * 100
d["pnl"] = (d["realized"] - d["implied"]) * 100
d = d.sort_values("realized").reset_index(drop=True)
filed = pd.to_datetime(d["filing_accepted_utc"], utc=True).dt.tz_convert("America/New_York").dt.tz_localize(None).dt.normalize()
day = filed.fillna(pd.to_datetime(d["report_date"]))  # NBIS and PDD have no filing, so they keep the calendar date
d["label"] = d["ticker"].replace({"CRWV": "CoreWeave (CRWV)"}) + "  " + day.dt.strftime("%b %-d")

STYLE = {"B0": ("#7F7F7F", "o"), "v0": ("#0072B2", "s"), "implied": ("#D55E00", "D")}
NAME = {"B0": "B0 (last-8 mean)", "v0": "Frozen model", "implied": "Options-implied"}
PROFIT, LOSS = "#009E73", "#CC79A7"
plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10})
fig = plt.figure(figsize=(6.15, 8.2), facecolor="white")
gs = fig.add_gridspec(2, 2, width_ratios=[1.45, 1], height_ratios=[3.1, 1.2], wspace=0.22, hspace=0.34)
ax = fig.add_subplot(gs[0, :]); hx = fig.add_subplot(gs[1, 0]); tx = fig.add_subplot(gs[1, 1])
mae = {m: d[f"err_{m}"].mean() for m in STYLE}

y = np.arange(len(d))
ax.hlines(y, d[["err_B0", "err_v0", "err_implied"]].min(axis=1), d[["err_B0", "err_v0", "err_implied"]].max(axis=1),
          color="#cfcfcf", lw=1.6, zorder=1)
for m, (c, mk) in STYLE.items():
    ax.scatter(d[f"err_{m}"], y, s=46, color=c, marker=mk, edgecolor="white", linewidth=0.8, zorder=3,
               label=f"{NAME[m]}: {mae[m]:.2f}")
ax.set_yticks(y, d["label"]); ax.invert_yaxis()
ax.tick_params(labelsize=10)
ax.set_xlabel("Absolute error (percentage points of |move|)", fontsize=10.5)
ax.set_title(f"Absolute error per report, n = {len(d)} scored reports", loc="left", fontweight="bold", fontsize=11.5, pad=30)
ax.text(0, 1.01, "Sorted by realised |move|, smallest at top.\nDates are filing dates; NBIS and PDD have none, so the calendar date.",
        transform=ax.transAxes, fontsize=9.5, color="#444", va="bottom", linespacing=1.3)
leg = ax.legend(title="Mean absolute error (pp)", loc="center right", bbox_to_anchor=(1.0, 0.5), frameon=True, facecolor="white", edgecolor="none", framealpha=1, fontsize=10,
                title_fontsize=10, alignment="left")
leg.get_title().set_fontweight("bold")
ax.grid(axis="x", color="#e8e8e8", lw=0.6); ax.set_axisbelow(True)
ax.set_xlim(0, 12)

tx.axis("off")
tx.text(0, 0.97, f"Differences in mean\nabsolute error are not\nsignificant (paired\nt-tests, p = {pvals.min():.2f} to {pvals.max():.2f}).", fontsize=10, color="#222",
        va="top", linespacing=1.4, transform=tx.transAxes)

bins = np.arange(-12, 14, 2)
n, edges, patches = hx.hist(d["pnl"], bins=bins, edgecolor="white")
for p, left in zip(patches, edges[:-1]):
    p.set_facecolor(PROFIT if left >= 0 else LOSS)
hx.axvline(0, color="#444", lw=0.8)
hx.axvline(d["pnl"].mean(), color="#222", lw=1.2, ls="--")
tx.legend(handles=[Patch(color=LOSS, label="Loss"), Patch(color=PROFIT, label="Profit"),
                   Line2D([], [], color="#222", lw=1.2, ls="--", label=f"Mean {d['pnl'].mean():+.2f} pp".replace("-", "\u2212"))],
          loc="lower left", bbox_to_anchor=(0, -0.1), frameon=False, fontsize=10, handlelength=1.0, handletextpad=0.5)
hx.tick_params(labelsize=10)
hx.set_xlabel("Straddle P&L: realised minus\nimplied (pp)", fontsize=10)
hx.set_ylabel("Reports", fontsize=10)
hx.set_title("Long straddle P&L, hypothetical", loc="left", fontweight="bold", fontsize=11)
hx.set_yticks(range(0, int(n.max()) + 2, 1 if n.max() < 8 else 2))
hx.set_ylim(0, n.max() + 2.2)
for s in ("top", "right"):
    hx.spines[s].set_visible(False); ax.spines[s].set_visible(False)
fig.savefig(here / "live_errors_paired.png", dpi=200, bbox_inches="tight", facecolor="white")
print(mae, d["pnl"].mean(), d["pnl"].std())
