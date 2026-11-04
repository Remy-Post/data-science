"""Project-wide paths and constants (one place, so notebooks and scripts agree)."""
from __future__ import annotations

from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "config"
DATA = ROOT / "data"
RAW = DATA / "raw"
PROCESSED = DATA / "processed"
LIVE = DATA / "live"
FIGURES = ROOT / "reports" / "figures"

PRICES_DIR = RAW / "prices" / "tiingo"
SEC_FILINGS = RAW / "sec" / "item202_filings.csv"
AV_DIR = RAW / "earnings_av"

ET = ZoneInfo("America/New_York")   # never hard-code -4/-5 (EDGE_CASES A.1-A.2)
SEED = 42

# Chronological split by release_ts_et (PLAN_DETAILS 6). The test set is scored once.
TRAIN_END = "2021-12-31"
VAL_END = "2023-12-31"
TEST_START = "2024-01-01"
TEST_END = "2026-11-04"

MARKET_TICKER = "QQQ"            # beta and abnormal moves are measured against QQQ
PRICE_TICKER_FOR_CIK = {1652044: "GOOGL"}   # GOOG/GOOGL share a CIK: use GOOGL prices (B.11)

# Okabe-Ito colour-blind-safe palette (course convention)
OKABE_ITO = ["#E69F00", "#56B4E9", "#009E73", "#F0E442", "#0072B2", "#D55E00",
             "#CC79A7", "#000000"]
