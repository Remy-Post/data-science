"""Standardised linear_v0 coefficients (train+val fit, as in the test run). Run from outside the repo:
python3 -I linear_v0_coefficients.py  (reads the repo read-only, writes the PNG next to this file)."""
import sys
from pathlib import Path
import matplotlib.pyplot as plt
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from src import models as M
from src.config import VAL_END

table = M.load_table()
fit_df = M.known_by(M.split_rows(table, "train", "val"), VAL_END)
rows = M.fit_rows(fit_df, "abs_move")
pipe = M.fit_spec(M.ModelSpec("linear", "v0"), rows)
names = [n.split("__", 1)[-1] for n in pipe.named_steps["prep"].get_feature_names_out()]
coef = pd.Series(pipe.named_steps["model"].coef_.ravel(), index=names) * 100  # percentage points per 1 SD
coef = coef.sort_values()

BLUE, ORANGE = "#0072B2", "#D55E00"
plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 11})
fig, ax = plt.subplots(figsize=(7.2, 5.4), facecolor="white")
ax.barh(coef.index, coef.values, color=[BLUE if v >= 0 else ORANGE for v in coef], height=0.65)
ax.axvline(0, color="#444", lw=0.8)
for y, v in enumerate(coef.values):
    ax.text(v + (0.012 if v >= 0 else -0.012), y, f"{v:+.2f}".replace("-", "\u2212"), va="center",
            ha="left" if v >= 0 else "right", fontsize=10, color="#222")
ax.set_xlim(coef.min() - 0.2, coef.max() + 0.12)
ax.set_xlabel("Change in predicted |move| per +1 SD of the feature\n(percentage points)")
ax.set_title("linear_v0: past move size dominates the prediction", loc="left", fontsize=12.5, fontweight="bold")
ax.text(0, -0.27, f"Fit on train + validation, n = {len(rows):,} events; intercept {pipe.named_steps['model'].intercept_*100:.2f} pp.\n"
        "Each term is per SD of the feature. The three sess_* terms are collinear,\nso only differences among them mean anything.",
        transform=ax.transAxes, fontsize=9.5, color="#444", va="top", linespacing=1.3)
for s in ("top", "right"):
    ax.spines[s].set_visible(False)
ax.grid(axis="x", color="#e5e5e5", lw=0.6); ax.set_axisbelow(True)
fig.tight_layout()
fig.savefig(Path(__file__).with_name("linear_v0_coefficients.png"), dpi=200, bbox_inches="tight", facecolor="white")
