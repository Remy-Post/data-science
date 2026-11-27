# Edge cases: every one must be handled, logged and (where marked [T]) unit-tested
Companion to [PLAN.md](../PLAN.md) and [PLAN_DETAILS.md](PLAN_DETAILS.md).

## A. Time and trading calendar
1. [T] SEC `acceptanceDateTime` is **UTC** despite looking like local time. Verified: NVDA `2026-08-26T20:21:19Z` = 4:21 pm EDT (after close); ADI `2026-08-19T11:03:13Z` = 7:03 am EDT (pre-market). Convert with `zoneinfo.ZoneInfo("America/New_York")`; never hard-code −4/−5.
2. [T] DST: 20+ years of EDT↔EST switches (latest Nov 1, 2026). Test dates on both sides of a switch.
3. [T] Session → reaction day: after_close → next trading session; pre_market → same session; intraday (09:30–16:00) → same session, flagged `intraday=1` (partial pre-release trading; test with and without).
4. [T] Weekend/holiday releases → next trading session. Build the NYSE calendar from the union of trading dates in price data (or `pandas_market_calendars`). Thanksgiving Nov 26, 2026 closed; Nov 27 closes 1 pm ET.
5. EDGAR filing *date* rolls to the next business day after 5:30 pm ET; always use acceptance *time*.
6. The 8-K can lag the press release (minutes, sometimes until the next morning). Cross-check session against Alpha Vantage `reportTime` (pre-market/post-market). If they disagree **and** the reaction day changes, flag the event and inspect it manually; report the agreement rate.

## B. Event identification
7. Item 2.02 is also used for preliminary results, guidance updates, restatements and investor days. Keep the **first** 2.02 per (CIK, fiscal quarter); match to AV `reportedDate` within ±1 trading day; log all dropped filings with a reason.
8. 8-K/A amendments: drop (keep only if no original exists).
9. Multi-item 8-Ks (2.02 + 7.01 + 9.01) are normal; match on the substring "2.02".
10. Foreign private issuers file 6-K/20-F/40-F, not 8-K: ARM, ASML, PDD, TRI, CCEP, FER, AZN. Exclude them from SEC-based events and list them in the report (they can still appear in the live options set).
11. Dual share classes (GOOG/GOOGL, same CIK 1652044): one event per CIK; use GOOGL prices consistently.
12. Renamed/acquired/delisted companies (EA, WBD; historical renames such as FB→META): key everything by **CIK**; map to Tiingo tickers via Tiingo metadata (start/end dates). If prices are missing, drop and log. EA's 2026 index status is unverified (not in SEC's current ticker list).
13. Recent listings (SPCX Jun 2026 IPO, CRWV, NBIS, ALAB…): fewer than 4 prior events → no history features. Exclude from training; keep in the live set with `short_history=1`.
14. Fiscal calendars differ (NVDA's fiscal year ends in January) and some companies change them. Order events by date; don't assume calendar quarters.

## C. Prices and returns
15. Splits and dividends (e.g. 10-for-1 splits in 2024): compute returns from **adjusted** closes; compare option strikes to **raw** prices.
16. Missing reaction-day price (halt, data gap) → drop the event and log it. Zero-volume days → flag.
17. Market-wide days (FOMC, CPI, index rebalances): also model `abnormal_move` = move − β·QQQ return; β needs ≥120 of the last 250 sessions.
18. Survivorship: the universe is 2026 members, so companies that left earlier are missing. State this in Limitations, with the 2026 union as partial mitigation.
19. Cross-source check: on snapshot days, Tiingo close vs Cboe `close`; report the median absolute difference.

## D. Leakage (the #1 way to lose marks)
20. [T] Every rolling feature uses data ≤ `pre_close` (shift by one session); assert `max(feature_date) < release_ts_et` per row.
21. Fundamentals: use XBRL facts by **filed** date < release, never by period end (the current quarter's numbers come out *at* the event).
22. Move-history features use only prior events.
23. Current-quarter EX-99.1 text is ex-post: allowed in explanatory analysis, never as a predictor. Use prior-quarter text for prediction.
24. Imputers, scalers and feature selection live inside `Pipeline`s fit on the training rows only.
25. Chronological splits only; test set used once. Choose hyperparameters (e.g. k) on validation.

## E. Targets and statistics
26. Heavy tails: IQR fences with the course's **median-of-halves** quartiles (see Python How-To Guide §2.5), not NumPy's default interpolation. Winsorize the training target at 1%/99%; report raw and winsorized results.
27. Sample statistics use `ddof=1` (course convention). Note that `StandardScaler` uses population SD.
28. Check the `big_move` class balance per split and report it; `big_move` is close to balanced (about 52% positive in train), so no class weighting is used.
29. Many features tested → treat significance as exploratory: p-values are raw (unadjusted) and the events are not independent.

## F. Options snapshots (live)
30. Expiry = first expiration **on or after** reaction_day. A same-day weekly expiry still contains the move, because it expires at that day's close.
31. ATM strike = closest to spot with call and put bid > 0 and spread ≤ 50% of mid; otherwise move to the next strike. Log the choice.
32. Use the last snapshot whose quotes **predate** the release: after-close reporters → the same-day 21:23 UTC run (4:23 pm EST), which should hold the 16:00 closing quotes (verify on the first evening), else the 19:37 run; pre-market and intraday reporters → the previous day's 21:23 run.
33. [T] Cboe quotes are delayed ~15 min and its two clocks differ: `timestamp` is UTC, per-option `last_trade_time` is ET, and neither is marked (verified on NVDA at 12:10 pm EST: `timestamp` `2026-11-04 17:10:20`, latest trade `11:55:19`). Store both plus our `collected_at_utc`. Reject stale snapshots (holidays) and any with an option `last_trade_time` after the release or without two-sided ATM quotes.
34. Spot: use the regular-session close or the ATM put-call-parity forward, not an after-hours last trade.
35. A ticker without options or with an HTTP 404 → log and continue; one failure never stops a run.
36. Optional refinement: subtract the residual (non-event) time value from the straddle (ORATS method). Note it as a limitation if not done.

## G. Collection and operations
37. SEC fair access: ≤10 requests/s, declared User-Agent; cache submissions JSON in `data/cache/`.
38. Tiingo free tier: 50 requests/hour, 1,000/day, 500 unique symbols/month. Pace about 75 s per request and make it resumable (~112 tickers ≈ 2.5 h).
39. Alpha Vantage free tier: 25 requests/day. Rate-limit errors come back as HTTP 200 with an "Information"/"Note" key, so detect them. Resumable over about 5 days.
40. Retries with exponential back-off on 429/5xx; fail fast on other 4xx.
41. GitHub Actions: cron is UTC; ET is EST (UTC−5) for the whole live window (Nov 1, 2026 → Mar 14, 2027), so the runs are at 2:37 and 4:23 pm ET. Runs can start late; use `concurrency`, `permissions: contents: write`, commit only `data/live/`, `git pull --rebase` before push, plus `workflow_dispatch` for manual runs.
42. Secrets: `.env` is git-ignored; keys go in Actions secrets; never print a key.
43. Don't use browser-spoofing user agents. Yahoo/Wikimedia rate-limit cloud IPs and Stooq has a JavaScript bot check, so avoid them.
44. Repo size: keep raw caches out of git; commit processed tables and gzipped CSV snapshots trimmed to expiries ≤ 45 days out and strikes within ±30% of spot (NVDA on Nov 4: 4,186 → 912 contracts, 110 → 27 KB), so ~54 runs stay small in the repo and the submission zip.

## H. Reproducibility and grading
45. Pinned versions (course stack), seed 42, notebooks run top-to-bottom, one `run_all` entry point; a fresh clone must reproduce the tables.
46. [T] Tests: UTC→ET across DST, reaction-day logic around holidays, no-leakage assertions, implied-move calculation, by-hand kNN/OLS vs sklearn.
47. Explain every method (formula plus what the sklearn function does). The spec requires this even for methods covered in class.
48. Data-robustness section: source authority, provenance log, cross-checks (items 6 and 19), missingness table, exclusions list.
49. Ethics/terms: modest request volume, private repo, Tiingo internal-use licence; cite all sources.
