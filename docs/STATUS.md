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

## 2026-12-06 (Sun): data/processed rebuilt on Alpha Vantage report dates
- The frozen Nov 4 table chose 5,799 of its 7,064 events (82%) by the 45-day gap rule, because Alpha Vantage
  dates had not been downloaded for every company. 352 of those 5,799 are other Item 2.02 filings, not
  earnings releases (TSLA 48 of 66).
- The rebuilt table lacks 24 genuine earnings 8-Ks that the first build had (for example NFLX 2023-07-19), all
  before 2024. The raw SEC filing list lost them when the daily data job overwrote it between Nov 6 and Dec 1.
  They are 0.3% of events and the table was not rebuilt again.
- Two of the 182 gap_rule events are not earnings releases, and both are test rows: WDAY 2026-09-29 (a
  restructuring 8-K that restates guidance) and MRVL 2026-11-02 (the Lumentum merger announcement with
  preliminary revenue). Dropping both from the model table and re-running the test evaluation gives
  linear_v0 -2.38% against B0 (p = 0.025) on 1,128 rows, against -2.36% (p = 0.026) on 1,130, so they were
  left in.
- `python -m src.run_all --rebuild` now gives 6,996 events (6,723 av_match, 182 gap_rule, 91 gap_rescue),
  6,957 modelling rows. `src.events` stops at TEST_END (Nov 4), so the historical test years do not
  include the live reports. Tables 2 and 4 to 7 and the Section 6 numbers in the report use this build.
- The frozen results stay reproducible: git tag `frozen-2026-11-04` (checkout, then `python -m src.run_all`),
  and `reports/tables/sensitivity_frozen_build.csv` keeps the frozen H1 test results.
- The live model `models/v0-2026-11-04` was trained on the frozen table and is unchanged; the live pilot
  numbers are not affected.

## 2026-12-05 (Sat): Cboe outage found and fixed
- **Outage:** from 2026-11-19 15:55Z every options snapshot got HTTP 403 (a Cloudflare block page) for all
  112 tickers, from GitHub Actions and from the Mac alike. The runs stayed green and committed 173-byte empty
  chain files, so nothing flagged it for 16 days. Usable chains exist for Nov 4–19 only.
- **Impact:** no evaluation implied move for ADI, ADSK, WDAY, ZS (Nov 24) or later reports; live sample is
  B0/v0 for every event but implied for about 21–25. The live test is reported as a pilot.
- **Cause and fix:** Cboe's CDN now refuses requests without a cboe.com `Referer`; the User-Agent does not
  matter. `collectors.common.CBOE_HEADERS` sends it from `options_snapshot` and `prices_cboe`. A dry run on
  ADBE, SNPS, AVGO and COST collected 2,522 contracts.
- **Loud failure:** `collectors.options_snapshot` now exits non-zero when no ticker succeeds (after writing its
  log); the workflow commits the log and then fails the run (tests in `tests/test_snapshot.py`).
- **Calendar:** Alpha Vantage calendar refreshed (`calendar_2026-12-05.csv`; the Monday refresh in daily-data
  never fired). Remaining live reporters, all after the close and checked against each company's release:
  SNPS Tue Dec 8; ADBE and AVGO Wed Dec 9; COST Thu Dec 10. Scheduled runs land 20–29 h late, so their
  predictions and chains must be run locally before 4 pm ET on each day.
- **Event hygiene found in the audit:** ZS was predicted after its Nov 23 release (excluded); CPRT's Nov 19
  calendar date was wrong (8-K on Dec 1, excluded); CRWD (filed Nov 23 vs calendar Dec 1) and MRVL (blocked by
  the 45-day guard) were never predicted.
- **Decisions:** no rebuild of data/processed (the Nov 4 build is final; the test set was
  scored once on Nov 27); v0 is the final model (same spec validation chose); web app frozen.

## 2026-12-05 (Sat): H2 back to the Welch test
H2 uses the Welch two-sample t-test (`scipy.stats.ttest_ind(equal_var=False)`) again, which the Test 2 notes cover.
The 2026-11-27 entry below records the earlier choice. `test_hypothesis_tests.csv` and
`validation_hypothesis_tests.csv` were regenerated; the H2 test statistic moved from 8.55 to 8.36. The report
discloses that this change came after the first test run.

## 2026-11-27 (Fri): methods trimmed to course topics
The project now uses only methods covered in COMP-4112, plus one deliberate exception (ROC-AUC).
- **Removed:** RMSE and F1; the Wilcoxon signed-rank test and its rank-biserial effect size; the Welch t-test
  (H2 uses the ordinary independent two-sample t-test, equal variances, `scipy.stats.ttest_ind` default);
  Holm/Bonferroni adjustment (`p_holm`), Cohen's d / d_z, t-test confidence intervals and one-sided p-values
  (`t_p_model_better`); the silhouette score (k for k-means comes from the inertia elbow plot only);
  year-blocked / expanding-window cross-validation inside train (`cv_score`, `--no-cv`); the log1p target
  variant (`log_target`, `log1p_abs_move`); the regularisation grids (logistic `C` and `class_weight`, MLP
  `alpha`) and MLP early stopping.
- **Now:** logistic regression uses scikit-learn defaults; the MLP tunes only `hidden_layer_sizes`; kNN tunes `k`
  and uniform vs distance weights; hyperparameters are chosen on the validation split.
- **Kept:** MAE, R², accuracy, precision, recall, confusion matrix and ROC-AUC (kept on purpose as the one method
  beyond the course); the two-sided paired t-test and the independent t-test; 1/99 percentile feature clipping
  and the winsorized-target robustness variant; median imputation; one-hot encoding; the chronological
  train/validation/test split; PCA; the k-means elbow; the options-implied move baseline; the by-hand OLS and kNN.
- Docs (PLAN, PLAN_DETAILS, EDGE_CASES, RESOURCES, report), the API's results column lists (`app/api/data.py`)
  and the web Results page (no RMSE, F1, Holm-p or effect-size columns) follow. The committed validation tables
  and figures under `reports/tables` and `reports/figures` still carry the old columns until
  `python -m src.evaluate` is re-run.

## 2026-11-05 (Thu): web app
- Health-check fixes merged (PR #1, CI green on 3.13/3.14/3.15) before the 19:37 UTC snapshot.
- Dashboard live at https://earnings.remypost.me (app/api FastAPI + app/web React/TS; deploy/README.md).
  The site is built on the Oracle box. The API runs on the Mac from a clone that tracks origin/main, reached
  over a reverse SSH tunnel; the offline copy is pushed every 5 min. Runs need APP_RUN_TOKEN, and every job
  is quota-free (tests/test_app_api.py checks this).
- The dashboard's "realized" move is display-only. The live scorer is still to write (see below).

## 2026-11-04 (Wed), night: health check
> Superseded: the numbers in this section (7,064 events, 7,018 modelled rows, the validation and test figures) come from the first build on Nov 4. The report uses the December 6 rebuild; see the 2026-12-06 entry above and `reports/tables/`.

- **Live predictions were failing silently** from 22:30 UTC (daily-data, then both scheduled
  snapshots, which GitHub started ~5 h late at 00:31 and 01:31 UTC): the new AV histories of
  ASML (from 1996) and AZN (2001) predate the price calendar and crashed `build_av_events`. The
  Nov 5 reporters were already predicted; nothing lost. Fixed, and the workflows now go red when
  the prediction step fails (it stays non-blocking for the data commit).
- Daily Tiingo list missed last week's reporters (only the newest AV calendar was read, which
  starts at its fetch date): AMD, ALAB, AMGN, BKNG have no Nov 4 bar yet. `live_tickers` now uses
  every calendar plus the SEC filings, and keeps a past reporter only until its reaction-day bar
  is in. Next daily-data run fills them.
- New live guards: no prediction once an Item 2.02 8-K for the company is on file within 45 days
  before the calendar's date (report came out early); a lagging price file is noted on the row.
  The live scorer (to write) must keep the earliest `created_at_utc` per `prediction_id`
  (overlapping runs + union merge can register an event twice) and take the implied move from
  `evaluation_implied_move`, not `implied_move_at_prediction` (no staleness checks).
- daily-data also refreshes VIX/NASDAQ-100 now (they ended Nov 3; matters for a final model with
  market features). Push retries abort a conflicted rebase first.
- Fresh-clone rebuild (offline, order in README): deterministic, 1,200 tests pass; with the new AV
  data events 7,064 -> 7,056 (pre-announcement and monthly-sales 8-Ks replaced by the real
  reports), SEC/AV timing agreement 92.6% -> 95.2%; validation unchanged (B0 0.0335, linear_v0
  0.0332, p = 0.44; AUC 0.685 vs 0.682). Rebuild deferred until every AV ticker is in (~Nov 8);
  until then the real-data parity test is an expected failure (xfail) with a "rebuild" message.
- Open (models audit, no bugs found): hyperparameters and the best model are picked on validation
  (validation is then a selection set; PLAN_DETAILS 6 now says so too); `big_move` is the majority
  class (52%), so lead with AUC/accuracy; no live scorer yet (MAE vs implied, straddle P&L, H3) before Dec 10;
  PLAN says implied move = straddle / spot, the code uses / forward (EDGE_CASES F.30-F.34).

## 2026-11-04 (Wed), evening
> Superseded: the numbers in this section (7,064 events, 7,018 modelled rows, the validation and test figures) come from the first build on Nov 4. The report uses the December 6 rebuild; see the 2026-12-06 entry above and `reports/tables/`.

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
> Superseded: the numbers in this section (7,064 events, 7,018 modelled rows, the validation and test figures) come from the first build on Nov 4. The report uses the December 6 rebuild; see the 2026-12-06 entry above and `reports/tables/`.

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
