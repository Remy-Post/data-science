# V1 pages (steps F2 and F3)

What each route shows, in order. Layout, type and words follow
[app/web/DESIGN.md](../../app/web/DESIGN.md); charts follow [CHARTS.md](CHARTS.md). Every page: the
page title states what the page is, the lede under it is one computed sentence that says where things
stand, then figures in the order below, each with its own finding as title. No section exists to fill
space. Every data region has loading, empty and error states, and the footer says how fresh the data
is.

The first reader is the course grader, arriving cold. Order every page so the answer comes before the
evidence and the evidence before the method.

## `/live` — the live test (F2)
Purpose: where the pre-registered test stands today, and proof that each prediction was locked first.

1. Title "The live test". Lede, computed, saying what is tested and where it stands: "Predictions of
   how far Nasdaq-100 stocks move on earnings day, each locked before its report. {scored} of
   {locked} are scored after {done} of {total} trading days; it is too early to rank the three
   sources." From 20 common reports the last clause becomes "{leader} is closest so far." Before the
   window: "...each locked before its report. The test starts {day}." After it: "...The test is
   finished: {scored} reports scored; {leader} was closest." Numbers stay with their nouns
   (non-breaking spaces).
2. **Scoreboard** (chart 2). The first thing a reader sees is who is closest, like for like, or that
   it is too early to say.
3. **Running error** (chart 3).
4. **Ledger strip** (chart 1), every locked report. It opens with the newest report picked, so the
   readout shows a real row with its `Seal` and lock time on first load: the proof that predictions
   were locked first is visible without touching anything. Each readout links to the company page.
   "Data to {day}" and "provisional" are said once, in the page's closing note; figure notes say
   only what is particular to the figure.
5. **Coming up**: a plain list grouped by day (day label rows as in the ledger) of the reports still
   to come in the window: ticker, company, before open / after close, and the `Seal` if already
   locked. No chart. First three days open; the rest behind one "Later (n reports)" disclosure.
6. **How to read this**: five short definitions as a description list, in this order: locked,
   baseline (B0), model (v0), options-implied move, realized move and what "not confirmed" means.
   One sentence each. This is the only place definitions live; charts link to it.
7. Source note: provisional scoring, where the data comes from, link to `/health`.

## `/company/:ticker` — one company (F2)
Purpose: everything about one company's earnings days, reachable from any ticker on the site.

1. Title: the company's name, with the ticker in mono beside it at body size (not as the title).
   Lede, computed from its past events (it does not repeat the gap paths' title, which keeps the
   median): "{Company} has {n} earnings reports on file since {first year}. The largest moved the
   stock {signed max}% on {day with year}." One report: "{Company} has one earnings report on file:
   {day with year}, a move of {signed}%." None: "{Company} has no past reports in the event data."
   and, when the live report's note says it files as a foreign private issuer: "...: it files as a
   foreign company, without the US earnings filing the history is built from."
   A day is the day the move happened (the reaction day), here and in every figure on the page.
2. **In the live test** (only if it has a locked report or reports in the window): one computed sentence,
   one seal line, one plain sentence when the day shifted, and the row as the picture. Scored:
   "{Company} {rose|fell} {x}% on {reaction day}. Its own history (B0) said {b0}%, the model (v0)
   {v0}% and options {implied}%; {closest} was closest." (the sign is read from the price path;
   "moved" only when the path does not have it; ties: "its own history and the model were equally
   close"; a source with no prediction is left out and named: "The model made no prediction.") Locked,
   not scored: "A prediction is locked for {Company}'s report." (and, once its release has passed, that
   it is out, or was due, and not scored yet.) The seal line: "Locked {moment}, before its report on
   {report day with weekday}, {session}." Then, only when the results came on another day than the
   report was due, or no filing was found: "It was due {day}; the results came a day later, after the
   close on {day}." / "No official filing was found, so the day is the earnings calendar's." The
   strip is the compact ledger: no figure title, no subtitle, no numeric readout block (the numbers
   are said once, in the sentence), no capsule round a selected row (with several rows the selection
   is the surface band alone, so an outlined "not confirmed" bar is never framed), the key under the
   chart, the table view kept. "Scoring is provisional" is its small note, linked to
   `/live#how-to-read`. Several rows: the sentence and the seal line are for the newest. "Reported" is
   said only when a filing confirms it; from the calendar alone a report "was due". If it reports
   later in the window the block is one sentence and no strip: "Reports {day}, {session}. Not locked
   yet." Tickers are never links to the page you are on.
3. **Gap paths** (chart 4), small multiples of the last eight reports.
4. **Implied history** (chart 9), if the company has a surface row. A missing value's reason is
   never printed as the API sends it (`null_reason` is pipeline text): one plain sentence by class.
   Before the report the title is in the past tense and names the last snapshot ("At the last snapshot,
   Fri, Nov 13, options priced 5.0% a day, up from 3.3% on Wed, Nov 4.").
5. **Past reports**: table of all past events, grouped by year (a year row, then its days; a day
   outside the current year never appears without its year): day, move (signed), typical day
   (sigma20), how many typical days the move was. The company's usual session is said once above the
   table ("...; after the close unless marked."), and only a report that differs has a sub-line.
   Newest first, 12 rows open, the rest behind "All {n} reports" (announced politely). The table is as
   wide as its content needs, left-aligned on the grid. The history stops at the last rebuild, so the
   section says "{n} reports on file, {first day with year} to {last day with year}.", and when a
   live-test report is later than the newest one in the table its note adds: "Its {day} report is in
   the live test above and joins this table when the history is next rebuilt." The gap paths' title
   says "last eight reports on file".
   A company with no past events shows no gap paths and no table; the lede says so.
6. Navigation: back to `/live`; previous and next company by ticker. Unknown ticker: the 404 page
   with a link to `/live`: "No company with the ticker {TICKER}." (the ticker as typed, upper-cased,
   in mono), one sentence on what company pages are, the live test as the way back; drawn inside the
   same one-screen-tall block the loading state uses, so nothing moves when the company list answers.
   The bottom navigation is one shape: "Back to the live test" on its own line, then two columns,
   Previous left and Next right (the word, the ticker link, the name under it).
Company names from the API are sometimes SEC upper case ("CISCO SYSTEMS, INC."): show them in title
case with the legal suffix kept ("Cisco Systems, Inc."), by rule in one helper with tests, never by a
hand-kept list.

## `/health` — the data pipeline (F2; nav label "Data")
Purpose: can the numbers be trusted today? Checked daily, and by a grader checking the data's
robustness.

1. Title "Data". Lede: what the page is, then the computed verdict, which must agree with everything
   below it: "Where the numbers come from and how fresh they are. Both scheduled jobs ran on time;
   the processed tables need a rebuild." (other forms: "...{n} of {m} scheduled jobs are late:
   {names}."; "...and the processed tables are current."). The lateness rule is stated in two short
   sentences under the jobs table, and each job row shows when it was due and when it ran.
   Every table has one sentence above it that says what it shows and, where a number could alarm,
   why it is as it is, at the place the reader meets it (prices: "7 of 112 price files end on the
   last market day. 93 end earlier by design: prices are kept current only for companies about to
   report." ).
2. **Scheduled jobs**: table, one row per job (options snapshot, daily data, SEC collection): what
   it does in a few words, when it last ran (a moment, with its age), how often it should run, and
   a state word (on time / late) in ink or `--alert` with the word, never colour alone.
3. **Option snapshots**: one sentence summing up the last twelve runs ("110 of 112 tickers each
   time; the two missing are {names}"), the latest three as rows, the rest behind a disclosure.
4. **Prices**: last market day, how many price files end on it, and the list of files more than
   five sessions behind (ticker and last day), if any.
5. **Earnings histories and calendar**: Alpha Vantage coverage (have of total, missing tickers),
   newest calendar file.
6. **Processed data**: whether a rebuild is needed and how many tickers are waiting; say plainly
   that validation tables predate them when so.
7. **Sources**: the provenance ledger: dataset, source, rows, last retrieved. This is the grader's
   "where did the data come from" table.
8. **Events on file**: filings, events, companies, SEC against Alpha Vantage timing agreement.
9. Link to `/runs` for the operator.
Tables only; no charts on this page.

## `/runs` — operator (F2; not in the main nav)
Parity with V0: the fixed list of quota-free jobs with what each does and its command; a token field
that unlocks running (the token is checked by the API; never stored beyond the session, never logged,
`type="password"`, 16px so phones do not zoom); start, live output stream, cancel; recent runs with
their state. When the API is unreachable the page says runs are unavailable and lists the jobs
disabled. The page never registers a prediction. Test it against the local API with a test token
only.

## `/` — the story (F3)
One scrolling page in chapters. Each chapter: a sentence that states its finding (computed), one
figure, at most three short paragraphs, and a link to the page that holds the detail.

| Chapter | Finding comes from | Figure |
|---|---|---|
| Opening | the page title is the question; the lede is the scoreboard's finding, as the verdict so far | The break (chart 10), wide, opening on the newest scored report; the scoreboard follows it as the first figure of the live-test chapter |
| The question | one well-known company's largest recent earnings move | Gap path, single (chart 4) |
| The data | the event field's finding, plus counts of filings, events, companies | Event field (chart 5), then the sources table from `/health` in brief |
| The market's guess | the heatmap's finding | Implied-move heatmap (chart 8); from F4 the 3D surface with this as its flat twin |
| The models | the time split, in words and one bar: trained to 2021, validated 2022-2023, test years sealed | A single labelled time bar, drawn as a chart with its own table view |
| What held up | the baseline chart's finding | Error against the baseline (chart 7), then tech versus non-tech (chart 6) |
| The live test | the running error's finding | Running error (chart 3), link to `/live` |
| Limits | none | A short list, each limit with its size where it can be measured |

Scroll behaviour (F3): chapters are plain sections in document order; the current chapter is marked in
a slim chapter list (sticky at the side from 1024px, hidden below). Nothing is pinned or hijacked in
F3; scroll-linked motion arrives with F4 and only for the two 3D figures.
