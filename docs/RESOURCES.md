# Resources: curated index (checked Nov 4, 2026)
Companion to [PLAN.md](../PLAN.md). Paths are relative to this file (`Assignments/Project/docs/`). Everything listed was opened or link-checked; section I lists what was reviewed and left out.

## A. Course materials (most useful first)
| Resource | Why it matters |
|---|---|
| [Project spec](<../COMP-4112 Project Spec.pdf>) | Requirements, report parts, rubric, deadline (Mon Dec 14, 2026, 11 pm) |
| [Python How-To Guide](<../../../Resources/COMP-4112 Python How-To Guide.pdf>) | The course's tested library versions; `course_quartiles` (median-of-halves) and IQR fences (§2.5); `ddof=1`; scalers; heatmap style |
| [Detailed Notes](<../../../Resources/Detailed Notes.pdf>) | How the course defines each method: §1.7 regex/data prep, §2.5 IQR, §3.3 normalising vs standardising, §4.1–4.6 kNN, confusion matrix, logistic and linear regression, train/val/test; §5.1–5.5 clustering, k-means |
| [Formula Sheet (Slides)](<../../../Resources/COMP-4112 Formula Sheet (Slides).pdf>) | Every formula with links to the exact slide; cite in the Methods section |
| [Python reference docs](<../../../Resources/Reference Docs/Python/>) | pandas cheat sheet, NumPy guide, Matplotlib cheat sheets, scikit-learn/SciPy/seaborn reference, stdlib (`re`, `statistics`) |
| [unit04a supervised learning](<../../../Lectures/Week 04 - Supervised Learning/unit04a_supervised_learning.pdf>) · [unit04b model evaluation](<../../../Lectures/Week 04 - Supervised Learning/unit04b_supervised_learning_model_evaluations.pdf>) · [unit05a clustering](<../../../Lectures/Week 05 - Unsupervised Learning/unit05a_unsupervised_learning_clustering.pdf>) | Lecture slides for every model in the plan (equations are images: render pages to read them) |
| [Week 05A transcript: regression, validation, k-fold](<../../../Transcripts/Week 05 - Lecture A - Linear Regression, Validation and K-Fold Cross-Validation (2026-10-06).md>) · [Week 04A: kNN](<../../../Transcripts/Week 04 - Lecture A - Supervised Learning and K-Nearest Neighbors (2026-09-29).md>) · [Week 03A: IQR outliers, normalization](<../../../Transcripts/Week 03 - Lecture A - R Plotting, Data Frames, IQR Outliers and Normalization (2026-09-22).md>) | How Dr. Lau explains these methods in his own words; match his terminology in the report |
| [Assignment 1](<../../Assignment 1/>) | the earlier submission (R): report layout, plot style, Okabe-Ito colours (#E69F00, #56B4E9, #009E73) |
| [`config/universe.csv`](../config/universe.csv) · [`collectors/`](../collectors/) | Starter files: 110 verified tickers (CIK, SIC, 2026 membership, NDXT flag) and stdlib HTTP/CSV/provenance helpers |

Course schedule (from unit01a slides): week 8 linear functions + hypothesis testing; 9 non-linear functions + gradient descent; 10 neural networks; 11 distributions + naive Bayes (Assignment 2 ~week 11, to confirm); 12 data reduction; 13 Test 2 (Thu Dec 3); 14 project help (Tue Dec 8).

## B. Cloud storage
- Google Drive, project folder (copies of these plan files): https://drive.google.com/drive/folders/111cnjYS4AW_23Cc-9uSAKpGUtfo-T-W1
- Google Drive, course folder: https://drive.google.com/drive/folders/1Ro0m38CH0n2ZpVCGm1FVdEZ7xnWz2Rn3
- Google Drive, Courses root: https://drive.google.com/drive/folders/1whjotHQBgmx5hhbEjxaG8_aHQQR1tLs0
- GitHub: account `Remy-Post`; project repo `Remy-Post/data-science` (private, to be created)

## C. Data source documentation (all link-checked)
- SEC EDGAR APIs (submissions JSON with `items` + `acceptanceDateTime`; XBRL `companyfacts`): https://www.sec.gov/edgar/sec-api-documentation
- SEC fair-access rules (User-Agent, ≤10 requests/s): https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data
- SEC 8-K item numbering (current numbers incl. 2.02 since Aug 23, 2004): https://www.sec.gov/submit-filings/filer-support-resources/how-do-i-guides/understand-automated-conformance-rules-edgar-data-fields
- Tiingo end-of-day API (free: 50 req/h, 1,000/day, 500 symbols/month): https://www.tiingo.com/documentation/end-of-day
- Alpha Vantage (EARNINGS: reportedDate, reportTime, estimatedEPS; EARNINGS_CALENDAR): https://www.alphavantage.co/documentation/
- Cboe delayed option chains (no key; redirects to `cdn-api.cboe.com`): `https://cdn.cboe.com/api/global/delayed_quotes/options/{TICKER}.json`. Fields: `timestamp`, `data.current_price`, `close`, `prev_day_close`, `iv30`, `options[]` with `option` (e.g. `NVDA261104C00120000` = root, YYMMDD, C/P, strike×1000), `bid`, `ask`, `iv`, `delta`, `gamma`, `vega`, `theta`, `open_interest`, `volume`, `last_trade_price`.
- Cboe VIX history (1990→): https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv
- FRED NASDAQ100 index (1986→): https://fred.stlouisfed.org/series/NASDAQ100 (CSV: https://fred.stlouisfed.org/graph/fredgraph.csv?id=NASDAQ100)

## D. Universe sources (Nasdaq-100 in 2026)
- Constituents as of Feb 1, 2026: https://topforeignstocks.com/indices/the-complete-list-of-constituents-of-the-nasdaq-100-index/
- NDXT tech-sector constituents (May 1, 2026): https://www.nasdaq.com/docs/index/ndxt
- Changes: WMT in / AZN out (Jan 20) https://ir.nasdaq.com/node/109851/pdf · SNDK in / TEAM out (Apr 20) https://finviz.com/news/343908/sandisk-corporation-to-join-the-nasdaq-100-index-beginning-april-20-2026 · June rebalance (+ALAB, CRWV, NBIS, RKLB, TER; −CHTR, CTSH, INSM, VRSK, ZS) https://nasdaqinc.gcs-web.com/node/110541 · SPCX fast entry (Jul 7) https://ir.nasdaq.com/node/110646/pdf · MRNA in / WBD out (Oct 9) https://ir.nasdaq.com/node/111076
- Index methodology: https://indexes.nasdaq.com/docs/Methodology_NDX.pdf

## E. Tooling docs
- scikit-learn: [Pipeline](https://scikit-learn.org/stable/modules/generated/sklearn.pipeline.Pipeline.html) · [KNeighborsRegressor](https://scikit-learn.org/stable/modules/generated/sklearn.neighbors.KNeighborsRegressor.html) · [LogisticRegression](https://scikit-learn.org/stable/modules/generated/sklearn.linear_model.LogisticRegression.html)
- Python [zoneinfo](https://docs.python.org/3/library/zoneinfo.html) · [pandas-market-calendars](https://pypi.org/project/pandas-market-calendars/) · [NYSE hours and holidays](https://www.nyse.com/markets/hours-calendars)
- [GitHub Actions `schedule` trigger](https://docs.github.com/en/actions/writing-workflows/choosing-when-your-workflow-runs/events-that-trigger-workflows#schedule) (UTC cron, may be delayed)

## F. Verified facts (use them; don't re-derive)
- Item 2.02 filings kept up to Nov 4, 2026 (December 6 rebuild, checked 2026-12-06): **7,604** filings (7,562 8-Ks, 42 8-K/As) for the 101 analysed companies, giving **6,996** events; **2,641** events for the 40 NDXT tech companies that file 8-Ks. The first build (Nov 4) counted 7,242 and 2,808 on a different filing rule; see `docs/STATUS.md`.
- Zero 8-K earnings filings (foreign 6-K filers): ARM, ASML, PDD, TRI, CCEP, FER, NBIS (+AZN).
- Release timing of the 2,641 tech events (ET, December 6 build): 88.3% after close, 11.1% pre-market, 0.6% intraday (all 6,996 events: 66.1%, 31.2%, 2.7%).
- Upcoming reports in the 110-ticker universe (Alpha Vantage calendar, Nov 4; only NVDA confirmed by the company; TEAM, VRSK, CHTR and ZS left the index in 2026): Nov 4 APP, ARM, MELI, QCOM (after close) · Nov 5 ABNB, AXON, MCHP, MNST, TEAM, VRSK · Nov 6 CHTR, MRNA · Nov 9 CEG, RKLB, TTWO · Nov 10 CRWV · Nov 11 CSCO · Nov 12 AMAT, NBIS · **Nov 17 NVDA** (after close; results ~1:20 pm PT, call 5 pm ET) · Nov 17 PDD · Nov 18 PANW · Nov 19 CPRT, INTU, ROST, WMT · Nov 24 ADI, ADSK, WDAY, ZS · Dec 1 CRWD, MRVL · Dec 9 ADBE, SNPS · Dec 10 AVGO, COST.
- NVIDIA date source: https://investor.nvidia.com/news/press-release-details/2026/NVIDIA-Sets-Conference-Call-for-Third-Quarter-Financial-Results/default.aspx
- Reachability from cloud IPs: SEC, Cboe, FRED, Alpha Vantage, Bank of Canada OK; Yahoo and Wikimedia return 429; Stooq requires a JavaScript bot check (don't use).

## G. Lakehead databases to confirm (to ask the library)
If available they upgrade the project: **WRDS** → OptionMetrics IvyDB (historical implied vol, so historical implied moves for every past event, not just the live window), I/B/E/S (analyst estimates and announcement dates/times), CRSP (survivorship-free prices incl. delisted), Compustat. Also **Bloomberg Terminal**, **LSEG Workspace** (I/B/E/S, Datastream), **S&P Capital IQ**. None were confirmed online; the plan works without them.

## H. Literature and benchmarks (for the report's intro and related work)
- Gao, Xing & Zhang (2018). Anticipating Uncertainty: Straddles around Earnings Announcements. *JFQA* 53(6), 2587–2617.
- Milian (2023). The Efficiency of Weekly Option Prices around Earnings Announcements. *JRFM* 16(5), 270. doi:10.3390/jrfm16050270
- EarningsWatcher (2026). Options implied move vs actual (28,898 US reports, 2023–26; commercial, treat as a lead): https://earnings-watcher.com/wiki/options-implied-move-vs-actual-earnings-study-2026
- ORATS (actual/implied ratio historically ≈85%): https://orats.com/blog/the-wildest-earnings-week-on-record
- Advisor Perspectives/Bloomberg (Jan 2025): options priced record 4.7% average S&P 500 earnings moves: https://www.advisorperspectives.com/articles/2025/01/14/traders-brace-biggest-s-p-earnings-reactions

## I. Reviewed and left out
- R How-To Guide and R reference docs: the project is in Python.
- `Notes.pdf` and `Formula Sheet.pdf`: superseded by `Detailed Notes.pdf` and the Slides version.
- `zz-linktest.pdf`: a link test, no content.
- `Admin/` and the Drive "Accommodation letter": private, not project material.
- Drive study docs (Test 1 review, mock midterm, learning quiz): exam prep only; optional method refreshers.
- Personal Gmail and Google Calendar: no course material found.
- Other GitHub repos: unrelated to this project.
