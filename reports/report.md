# Can free data predict earnings-day moves? A pre-registered test on Nasdaq-100 technology stocks

*COMP-4112 Introduction to Data Science, term project. Remy Post. Draft started 2026-11-04;
sections marked TODO are filled in as results arrive (plan: docs/STATUS.md).*

## 1. Problem and motivation

Four times a year every listed company reports its earnings, and its share price often jumps
or drops more on that one day than in the previous month. Traders pay for this "event risk"
through options: before a report, the price of an at-the-money straddle (a call plus a put)
tells us how large a move the market expects. Two questions follow, both of direct value to
anyone who holds, hedges or trades these stocks:

1. **Is the size of the move predictable from free, public, pre-release information?** If a
   model using the company's own history, recent volatility, market conditions and filed
   fundamentals predicts |move| better than the simple rule "it will move as much as it did
   on its last eight reports", then event risk is partly forecastable.
2. **Do options price that risk correctly?** If realized moves are systematically smaller
   than implied moves, selling straddles before earnings earns a premium; if some group
   (for example AI-exposed technology names in 2026) moves *more* than options imply, buying
   them does.

We focus on the 2026 Nasdaq-100, comparing its technology-sector members (the NDXT index,
45 stocks) with the rest.

**Research question.** Using only information available before an earnings release, how well
can we predict the size of a Nasdaq-100 stock's earnings-day move, and is that prediction
better than (a) a naive history baseline and (b) the options market's implied move?

- **H1.** A model on pre-event features beats the baseline "mean |move| of the last 8 events"
  on out-of-time data (lower mean absolute error; paired t-test).
- **H2.** Technology names have larger and less predictable moves than non-technology names.
- **H3 (live window).** Options imply moves that are on average larger than realized moves,
  except for AI-heavy names. (A lead from practitioner studies, tested rather than assumed.)

**What is new here.** Historical implied moves are sold by data vendors, so studies of H3 are
either commercial or use paid databases. This project collects its own options data: a
scheduled job records the full option chains of every universe stock twice a day from
2026-11-04, and the model's prediction for each report is committed to a public-timestamped
git history *before* the report comes out. The live comparison of model vs options vs baseline
on 36 reports (Nov 4 – Dec 10, 2026) is therefore a pre-registered test on data that did not
exist before this project — it cannot be looked up.

## 2. Data

TODO: final counts after the pulls complete. Sources (all free; collection code in `collectors/`):

| Data | Source | Used for |
|---|---|---|
| Earnings releases (8-K Item 2.02), 2004–2026 | SEC EDGAR submissions API | event dates and exact release times |
| Report dates, report times, EPS estimates/surprises | Alpha Vantage EARNINGS | timing cross-check, surprise history |
| Daily prices 2003–2026, raw and adjusted | Tiingo end-of-day API | moves, volatility, beta |
| Second price source | Cboe daily history | cross-check, live-window fallback |
| Fundamentals with filing dates | SEC XBRL company facts | revenue growth, R&D intensity, margins, market cap |
| Press-release text (EX-99.1) | SEC EDGAR archives | prior-quarter AI-term rate |
| VIX, NASDAQ-100 index | Cboe, FRED | market conditions |
| Option chains (self-collected, twice daily) | Cboe delayed quotes via GitHub Actions | implied moves (live test) |

**Collection system.** TODO: diagram. Every pull is logged in `data/_provenance.csv` (time,
source, rows, file). The options job runs on GitHub's servers at 19:37 and 21:23 UTC each
weekday and commits its files; the commit history is the timestamp record.

## 3. Robustness of the data

TODO (planned content): authority of each source (SEC is the legal filing record; exchange data
from Cboe); cross-checks — SEC acceptance time vs Alpha Vantage report time (agreement rate,
92.6% on the first 1,257 matched events; the disagreements are mostly Alpha Vantage labelling
after-close reports as pre-market), Tiingo vs Cboe closes; missingness table; exclusions table
(foreign filers without 8-Ks, delisted EA, short histories, dropped filings with reasons);
known quirks found during collection (Cboe rate limiting, chains Cboe refreshes only daily,
the college network blocking sec.gov, UTC timestamps that look like local time).

## 4. Methods

TODO: for each method, the formula, what the scikit-learn function does and how it is tuned.
Baseline B0; linear regression (with a by-hand normal-equation check); k-nearest neighbours
(by-hand check); logistic regression for big moves; k-means company profiles; chronological
train/validation/test split; paired t-test (two-sided) against B0; independent two-sample t-test (equal variances) for H2.

## 5. Code

TODO: pipeline diagram (collectors → events → labels → features → models → evaluate →
notebooks) and key snippets.

## 6. Results

TODO.

## 7. Limitations

TODO (known so far): free data only; survivorship (2026 members); 8-K acceptance time as a
proxy for the press-release time; no historical implied moves, so H3 rests on the live window
(small n, a pilot); Cboe chains that are refreshed only daily for a few tickers.

## References

TODO: see docs/RESOURCES.md H.
