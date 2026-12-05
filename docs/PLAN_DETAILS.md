# Plan details: design spec
Companion to [PLAN.md](../PLAN.md). Edge cases are in [EDGE_CASES.md](EDGE_CASES.md); every source and link is in [RESOURCES.md](RESOURCES.md).

## 1. Research question and hypotheses
**RQ.** Using only information available before an earnings release, how well can we predict the *size* of a Nasdaq-100 stock's earnings-day move, and is that prediction better than (a) a naive history baseline and (b) the options market's implied move?

- **H1.** A model on pre-event features beats the baseline "mean |move| of the last 8 events" on out-of-time data (lower MAE, paired t-test).
- **H2.** Tech names (NDXT members) have larger and less predictable moves than non-tech Nasdaq-100 names.
- **H3 (live window only).** Options imply moves that are, on average, larger than realized moves, except for AI-heavy names. This is a lead from the literature to test, not a claim to assume.

**Why it's interesting (report "problem" section):** traders pay for earnings-event risk through options. Knowing whether event risk is predictable from free data, and whether options over- or under-price it for tech/AI names, is directly useful to investors (ROI angle).

## 2. Definitions (use these exact names in code)
- **Event:** first 8-K containing Item 2.02 per company per fiscal quarter (dedupe rules in EDGE_CASES.md §B).
- **release_ts_et:** `acceptanceDateTime` (UTC) converted to America/New_York.
- **session:** `pre_market` (<09:30 ET), `intraday` (09:30–16:00), `after_close` (≥16:00).
- **reaction_day:** first NYSE trading session whose close happens after `release_ts_et` (after_close → next session; pre_market and intraday → same session).
- **pre_close:** adjusted close of the last session that closed before the release.
- **move:** `adj_close(reaction_day) / pre_close − 1`. **abs_move** = |move|.
- **abnormal_move:** `move − β·r_QQQ(reaction_day)`, where β is the OLS slope on daily returns over the 250 sessions ending two days before the release (need ≥120 observations).
- **σ20:** sample SD (`ddof=1`) of daily returns over the 20 sessions ending at pre_close.
- **big_move:** `abs_move > 2·σ20`.
- **implied_move (live):** `(call_mid + put_mid) / forward`, where `forward = K + call_mid − put_mid` is the undiscounted put-call-parity forward at the same strike K, from the last snapshot before the release. Expiry = first expiration on or after reaction_day (a same-day weekly counts, F.30), standard option root only. K = the strike closest to the underlying (spot; the regular-session close for a chain taken after the close, F.34) whose call and put both have bid > 0, ask ≥ bid and spread ≤ 50% of mid, else the next-closest strike (F.31). Forward, not spot: it comes from the same simultaneous quotes as the straddle and ignores after-hours trades that can already reflect the release (F.34; MELI 2026-11-04: 7.79% on the after-hours spot vs 7.06%).

## 3. Data sources and tables
| Table | Source | Key columns |
|---|---|---|
| `config/universe.csv` | Nasdaq lists + SEC (done, 110 rows) | ticker, cik, sic, member flags, `in_ndxt_2026_05_01` |
| `data/raw/sec/item202_filings.csv` | SEC submissions API | cik, accession, form, items, acceptance_utc, primary_doc |
| `data/processed/events.csv` | built | event_id, ticker, cik, release_ts_et, session, reaction_day, fiscal_qtr |
| `data/raw/prices/tiingo/{T}.csv` | Tiingo EOD | date, open, high, low, close, volume, adj*, divCash, splitFactor |
| `data/raw/xbrl/{cik}.json` (cache) | SEC companyfacts | Revenues, R&D, shares outstanding, with **filed** dates |
| `data/raw/earnings_av/{T}.json` | Alpha Vantage EARNINGS | reportedDate, reportTime, estimatedEPS, reportedEPS |
| `data/raw/market/*` | Cboe VIX, FRED NASDAQ100 | date, close |
| `data/live/options/YYYY-MM-DD/*.csv.gz` | Cboe delayed chains | snapshot_utc, ticker, expiry, cp, strike, bid, ask, iv, delta, oi |
| `data/live/predictions.csv` | our model | event, predicted abs_move, implied_move, committed_at (git) |
| `data/processed/model_table.csv` | built | one row per event: features + targets |

## 4. Features (all computed from data ≤ pre_close)
History: mean and max |move| over the last 4 and 8 events, count of prior events, mean |abnormal move|.
Volatility/price: σ20, σ60, 20-day run-up, 60-day momentum, β250, log market cap (price × shares from the latest **filed** XBRL), 5/60-day volume ratio.
Market: VIX close at pre_close, QQQ 20-day return, NASDAQ100 20-day volatility.
Calendar: session, weekday, fiscal quarter number, days since the previous event.
Fundamentals (latest 10-Q/10-K **filed before** the release): YoY revenue growth, R&D/revenue, gross margin, loss-maker flag.
Surprise history (Alpha Vantage, prior quarters only): mean |surprise %| over the last 4 quarters.
Text (prior-quarter EX-99.1 only): AI-term rate via `re` (terms: "artificial intelligence", "AI", "generative", "GPU", "data center", "machine learning"), document length.
Group flags: tech (NDXT), SIC 2-digit.

## 5. Models
1. **Baseline B0:** mean |move| of the last 8 events (fallback: last 4).
2. **Linear regression** (sklearn `LinearRegression`), plus a by-hand least-squares version (normal equation `β = (XᵀX)⁻¹Xᵀy` via NumPy) that must match to 1e-8.
3. **kNN regression and classification**, k ∈ {3, 5, 7, 9, 15, 25}, distance-weighted vs uniform; also a by-hand Euclidean kNN that matches sklearn on a sample.
4. **Logistic regression** for `big_move`, scikit-learn defaults (no tuning).
5. **k-means** on standardized per-company reaction profiles (mean |move|, σ, tech flag); choose k by elbow/inertia; describe the clusters.
6. If covered in class later: MLP (week 10; only `hidden_layer_sizes` is tuned), naive Bayes (week 11), PCA (week 12).
All preprocessing (imputer, scaler) goes inside sklearn `Pipeline`s.

## 6. Validation protocol
- Chronological split by `release_ts_et`: train ≤ 2021-12-31, validation 2022–2023, test 2024-01-01 → 2026-11-04. Never shuffle across time.
- Tune hyperparameters on the validation split (the course's validation-set method): kNN `k` and uniform vs distance weights, MLP `hidden_layer_sizes`; logistic regression uses sklearn defaults and k-means `k` comes from the inertia elbow plot. Then refit train+val and score the test set **once**.
- Regression metrics: MAE, R², plus the share of events where the model beats B0. Classification: confusion matrix, accuracy, precision, recall, ROC-AUC.
- Hypothesis tests (course week 8): paired t-test (two-sided) on |error| model vs B0; tech vs non-tech difference in abs_move (independent two-sample t-test, equal variances, `scipy.stats.ttest_ind` default).
- Robustness: winsorized vs raw target; abnormal vs raw move; excluding intraday releases; excluding 2020.

## 7. Live test (self-collected data)
- GitHub Actions snapshots all universe tickers (+QQQ, SPY) at 19:37 and 21:23 UTC on weekdays (2:37 and 4:23 pm EST for the whole window); files are committed to the repo, so commit timestamps prove when data was captured.
- Before each live release, commit a prediction (abs_move, big_move) to `data/live/predictions.csv` (pre-registration), ideally from the snapshot workflow itself: the 19:37 run for same-day after-close reporters, the 21:23 run for next-morning reporters. The models aren't ready until ~Nov 22, so stage it: B0 as soon as events and prices are in (target Nov 6); a frozen v0 (linear regression on history and volatility features) from ~Nov 13; the final model from ~Nov 22. Final-model scores for earlier live events use only frozen pre-release data and are reported separately as post-hoc.
- After each event, compute realized move (Tiingo) and implied_move (last pre-release snapshot). Compare model vs implied vs B0: MAE and hit rate. Report hypothetical straddle P&L as `abs_move − implied_move` (buy if model > implied) for illustration only.
- Expected sample: up to 36 reports with reaction days Nov 5–Dec 11, 32 of them from current members; Nov 4's four after-close reporters count only if snapshotted that day (list in RESOURCES.md §F). Small n, so report it as a pilot.

## 8. Repo layout
```
data-science/
  PLAN.md  README.md  requirements.txt  .env.example  .gitignore
  COMP-4112 Project Spec.pdf
  config/universe.csv
  collectors/  common.py universe.py sec_events.py prices_tiingo.py
               av_earnings.py market.py xbrl.py press_text.py options_snapshot.py
  src/         events.py labels.py features.py models.py evaluate.py by_hand.py
  notebooks/   01_quality.ipynb 02_eda.ipynb 03_models.ipynb 04_live.ipynb
  tests/       test_sessions.py test_leakage.py test_implied_move.py test_by_hand.py
  data/        raw/ processed/ live/ cache/(ignored) _provenance.csv
  reports/     figures/ report.md → report.pdf
  .github/workflows/options-snapshot.yml
```

## 9. Report outline (maps to the spec's required parts)
1. Problem and motivation (RQ, H1–H3, why investors care) → rubric "problem" 20%.
2. Data: sources, collection system (Actions snapshots, provenance log), dataset sizes → "data" 30%.
3. Robustness: source authority, cross-checks (SEC vs AV timing agreement %, Tiingo vs Cboe close), missingness, exclusions table → "data".
4. Methods: each model's formula and how the sklearn function works; by-hand checks → "methods" 20%.
5. Code: structure diagram, key snippets/screenshots.
6. Results: test-set tables, confusion matrix, error distributions, tech vs non-tech, k-means clusters, live pilot vs options → "results" 20%.
7. Limitations: free data, survivorship, small live n, 8-K timing proxy, no historical implied moves (unless WRDS).
Figures use Okabe-Ito colours: #E69F00, #56B4E9, #009E73, #F0E442, #0072B2, #D55E00, #CC79A7, #000000.

## 10. Timeline with checkpoints
| Dates | Work | Done when |
|---|---|---|
| Nov 4–6 | repo, `.env`, snapshot workflow live, SEC events, Tiingo pull started, AV pull started (5 days) | first Actions commit exists; `item202_filings.csv` built; B0 predictions committing |
| Nov 7–13 | events table, labels, data-quality notebook, frozen v0 for live predictions | `events.csv` + quality report with counts and cross-checks; v0 predictions committing |
| Nov 14–22 | features, baselines, models, validation tuning (Assignment 2 ~week 11) | validation results table; final model frozen for live predictions |
| Nov 23–Dec 1 | test-set evaluation, hypothesis tests, by-hand checks | frozen test results |
| Dec 3 | Test 2, no project work | |
| Dec 4–10 | live results (last events Dec 9–10), figures | live table + plots |
| Dec 11–13 | report, README, zip, fresh-clone rerun | zip passes a clean run |
| Dec 14 | submit by 11 pm (aim earlier) | submitted |
