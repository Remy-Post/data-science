# Project status (kept current; newest first)

## Daily live-test checklist (Nov 5 – Dec 11)
1. Both snapshot runs committed (`gh run list --workflow options-snapshot.yml`); re-run with
   `gh workflow run options-snapshot.yml` before 4 pm ET if one is missing.
2. Every report in the next session has a committed prediction in `data/live/predictions.csv`
   *before* its release (`python -m src.live predict --horizon 1`, then commit + push).
3. Alpha Vantage: run `python -m collectors.av_earnings` once a day until all tickers are in
   (25 requests/day); refresh the calendar weekly with `--calendar`.
4. After each reaction day: `python -m collectors.prices_tiingo --update --tickers <reporters> QQQ SPY`.

## Checkpoints (from PLAN_DETAILS 10)
| Date | Done when | State |
|---|---|---|
| Nov 6 | first Actions commit; item202_filings.csv; B0 predictions committing | done Nov 4 |
| Nov 13 | events.csv + quality report with counts and cross-checks; v0 predictions committing | v0 frozen and predicting Nov 4; quality notebook pending |
| Nov 22 | validation results table; final model frozen for live predictions | |
| Dec 1 | frozen test results | |
| Dec 10 | live table + plots | |
| Dec 13 | report done; zip passes a fresh-clone run | |

## 2026-11-04 (Wed), evening
- Tiingo initial pull complete: 112 tickers, 0 failures (finished 22:05 UTC); the Nov 5
  reporters updated to the Nov 4 close (match Cboe's post-close closes).
- Rebuilt on the full data: events 7,064 (101 companies; the fixed gap-rescue rule recovered
  8 real reports, e.g. AMAT 2025-11-13); labels 7,018 ok, 20 dropped as suspect bars, 20 without
  a pre-close price, 6 pending; model_table.csv 7,018 rows (train 5,129 / val 752 / test 1,137),
  leakage audit passes, build deterministic. Sparse for now: fiscal_q and hist_abs_surprise4
  (18%, need the Alpha Vantage histories: 24 tickers a day).
- Validation (2022-2023, n = 735; test set untouched): MAE B0 0.0336, linear_v0 0.0333 (-1.0%,
  paired t p = 0.43), every other model equal or worse; big_move ROC-AUC logistic_v0 0.685 vs
  B0 rule 0.682. History dominates; nothing beats it clearly yet.
- **v0 frozen** (`models/v0-2026-11-04`, linear on history + volatility + session, 6,616 events
  to 2026-11-03) and predicting: first v0 rows for the six Nov 5 reporters, as of the Nov 4
  close (below the implied move for all six).
- Second review round on the real data: XBRL fundamentals, press-release text,
  market series and quality checks, features, the core pipeline, plus the new models and
  evaluation layer (`src/models.py`, `src/evaluate.py`). Main fixes: unusable XBRL share counts
  (unit errors up to 1e6x, zeros) and years-old quarters dropped; fiscal Q4 derived for
  16-week-Q4 filers; reported quarters beat derived ones; market-cap split adjustment by filing
  date; FRED NASDAQ-100 replaced by QQQ before 2006; suspect Tiingo bars (flat, or off Cboe's
  close) drop the event (EDGE_CASES C.16); two pandas-3 crashes in events.py; redaction and
  redirect hardening; frozen-model pickles loadable outside `__main__`; best model chosen on
  validation, never on test.
- XBRL re-run in Actions with the extra tags: 159,220 facts; only gap left is XEL revenue
  after 2020 (utility tag, non-tech). Press-release text: 7,503 of 7,625 filings parsed.
- F.32 verified on the first post-close runs: at 16:35 ET Cboe still shows the 16:00 closing
  option quotes (parity forward = close; no option trade after 16:00 except QQQ/SPY to 16:15),
  but its underlying `current_price` includes after-hours trades (MELI 1,650.00 against a
  1,739.88 close, minutes after its release). Centring the ATM search on that price would have
  inflated MELI's implied move from 7.06% to 7.79%. Fixed: chains generated after the close are
  centred on the regular-session close (`src.live.snapshot_spot`, EDGE_CASES F.34).
- GitHub ran neither scheduled snapshot today; manual dispatches at 20:03 and 21:35 UTC covered
  both. `daily-data.yml` now repeats the prediction step as a backup.
- Live predictions from frozen models: `src.live.live_features` replays the model table's
  feature functions with the last available close as the end of every window; `predict` handles
  B0 and frozen models (`LIVE_MODELS`); a model needing fundamentals is refused rather than fed
  imputed values. Tests: look-ahead, short history, CIK de-duplication (GOOG/GOOGL) and a
  real-data parity test against model_table.csv.

## 2026-11-04 (Wed)
- Project moved to `~/Projects/Data Science` (the PyCharm project; git
  remote `origin` = Remy-Post/data-science). The first copy in the course folder
  (`Assignments/Project`) is no longer used. Course materials stay in the course folder:
  `~/Academic/Year 3/Fall/Courses/Introduction to Data Science (COMP-4112)/Resources`.
- Python: default 3.15 (newest stable, 3.15.2), floor 3.13 (course-tested); CI matrix
  3.13/3.14/3.15 + an informational 3.16-alpha job for the collectors. Verified: the pinned
  stack installs wheels-only on 3.13/3.14/3.15 and all 755 tests pass on each.
- GitHub secrets TIINGO_API_KEY and ALPHAVANTAGE_API_KEY added → `daily-data.yml`
  refreshes SEC filings, Alpha Vantage (24/day) and live-ticker prices at 23:45 UTC weekdays.
- The 19:37 UTC scheduled snapshot did not run on the first day (new-repo schedule lag);
  a manual run at 20:03 UTC (3:03 pm ET) covered the Nov 4 after-close reporters.
- Repo `Remy-Post/data-science` created (private, no licence).
- Snapshot workflow live: push-triggered test run 17:40 UTC OK (110/112 tickers; EA delisted 403,
  WBD no options). Scheduled runs 19:37 and 21:23 UTC.
- Findings: Cboe's Cloudflare rate-limits after ~100 fast requests (now 1 s spacing + 45 s back-off);
  some chains are regenerated only once a day at Cboe (MELI, ALNY, INSM, AZN, CCEP, FER: 06:05 ET
  timestamp) and are flagged by `cboe_lag_min`.
- SEC hosts do not resolve on the college network's DNS → SEC collectors run in GitHub Actions
  (`sec-collect.yml`). `item202_filings.csv`: 7,625 filings (7,583 8-K, 42 8-K/A), 101 CIKs.
- Tiingo full pull started 17:43 UTC (75 s/request, ~2.4 h). Alpha Vantage: calendar + 24 tickers.
- events.csv: 7,056 events; SEC vs AV reaction-day agreement 92.6% on the 1,257 AV-matched events
  (AV mislabels many NVDA after-close reports as pre-market → SEC timing is authoritative).
- B0 predictions committed 18:04 UTC for the Nov 4 (APP, ARM, MELI, QCOM) and Nov 5 reporters.
- Workflow building XBRL fundamentals, press-release text, market data, by-hand OLS/kNN,
  features + leakage tests, and reviewing/testing the core modules.
