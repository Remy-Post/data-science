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
| Nov 13 | events.csv + quality report with counts and cross-checks; v0 predictions committing | |
| Nov 22 | validation results table; final model frozen for live predictions | |
| Dec 1 | frozen test results | |
| Dec 10 | live table + plots | |
| Dec 13 | report done; zip passes a fresh-clone run | |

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
