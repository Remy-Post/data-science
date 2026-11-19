# V1 pages (steps F2 and F3)

What each route shows, in order. Layout, type and words follow
[app/web/DESIGN.md](../../app/web/DESIGN.md); charts follow [CHARTS.md](CHARTS.md). Every page: the
page title states what the page is, the lede under it is one computed sentence that says where things
stand, then figures in the order below, each with its own finding as title. No section exists to fill
space. Every data region has loading, empty and error states, and the footer says how fresh the data
is.

**One title block on every route** (the story, `/live`, a company, `/health`, `/runs` and both not-found pages): the title at 2rem on a
phone and 2.75rem from 768px, then the lede (the serif in full ink, 1.25rem and 1.5rem, 34rem measure; DESIGN.md section 4), set by `Page`.
Market days are "trading days" everywhere (DESIGN.md section 9).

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
   five trading days behind (ticker and last day), if any.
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
only. The lede is the same sentence in every state (it must not change length when the job list arrives); "Runs are unavailable: ..." is
said once, above the job list.

## `/` — the story (F3)
One scrolling page in chapters. Each chapter: a sentence that states its finding (computed), one
figure, at most three short paragraphs, and a link to the page that holds the detail.

| Chapter | Finding comes from | Figure |
|---|---|---|
| Opening | the page title is the question; the lede is the scoreboard's finding, as the verdict so far | The break (chart 10), wide, opening on the newest scored report; the scoreboard follows it as the first figure of the live-test chapter |
| The question | one well-known company's largest recent earnings move | Gap path, single (chart 4) |
| The data | the event field's finding, plus counts of filings, events, companies | Event field (chart 5), then the sources table from `/health` in brief |
| The market's guess | the heatmap's finding (the chapter's one claim; the figure's caption says what the grid covers) | Implied-move heatmap (chart 8); from F4 the 3D surface with this as its flat twin |
| The models | the split in words: "Models learn from the years to 2021 and are compared on 2022 and 2023; the years from 2024 stay sealed for that comparison." (the figure's caption is the more specific count by time) | A single labelled time bar, drawn as a chart with its own table view |
| What held up | the baseline chart's finding | Error against the baseline (chart 7), then tech versus non-tech (chart 6) |
| The live test | the running error's finding | Running error (chart 3), link to `/live` |
| Limits | none | A short list, each limit with its size where it can be measured |

Scroll behaviour (F3): chapters are plain sections in document order; the current chapter is marked in
a slim chapter list (fixed in the right margin of the viewport from 75rem, hidden below). Nothing is pinned or hijacked in
F3; scroll-linked motion arrives with F4 and only for the two 3D figures.

### As built (F3, PR #16)
Where the built story differs from, or settles, the table above:
- **Type roles (round 4).** Each chapter makes one claim. Page title 2.75rem (2rem on a phone); the opening lede is the verdict, in full ink at 1.5rem (1.25rem under 768px); chapter title 2rem; the chapter's finding 1.5rem serif in ink (1.25rem on phones); a figure's title inside a chapter is a caption (sans, 1.0625rem, medium, ink, 34rem measure, still the heading element: `Figure titleStyle="caption"`, provided to every story figure).
- **One page column.** The page is a 45rem plate, centred, with symmetrical side padding at every width; the break is plate width too. The chapter list stands in the right margin from 75rem and is hidden below. Every other route uses the same plate.
- **Title and lede.** The page title is the question ("Can free data predict how far a stock moves on earnings day?"), set with `Page size="story"` and the block starting 2rem under the top bar, so the break's plot is on the first screen at 1440 x 900 and its landing value at 390 x 844. The lede is the scoreboard's verdict in plain words, no codes ("Too early to call. After 15 reports, each stock's own history has missed by the least: 3.44 percentage points on average, against 3.78 for the model and 3.91 for the options market."), computed (the "Too early to call" form under 20 common reports; ties; nothing scored) and dated "As of {day}:" when it comes from a copy. B0 and v0 are introduced in the models chapter.
- **The opening has no chapter title of its own.** The page title is its title, the break's finding is its h2, and the chapter list calls it "The verdict". The other seven chapters have a plain noun-phrase h2 (2rem) that the chapter list repeats word for word.
- **The break** is redrawn for the opening (CHARTS.md chart 10): a caption framing one example, the stepper as one quiet row above the plot with the results line and the seal under it, bracket labels in words ("History ±6.5%"), a 4px landing stroke with an ink hairline across the brackets, no legend. How to read sits under the caption from 768px and under the plot on a phone.
- **Links.** The opening and the live-test chapter both link to `/live`; the question links to the company page, the data and market chapters and the limits to `/health`. The models and what-held-up chapters have no link: no page holds validation detail, and the figures' table views carry it.
- **The Seal** is shown once in the live-test chapter, under "The first {n} predictions were locked together:" (several predictions are locked in the same second, so no one company is named); the break's readout also carries one, so it appears twice on the page. The paragraph above says where the lock time comes from: each prediction is written to the prediction file with its time before the company reports, and the file's history in git shows it was not changed afterwards.
- **Heatmap.** In the story only the reported and the reporting-soon companies are drawn; "Show the other {n} companies" under the grid opens the rest (the chart's `collapseRest` prop). The table view lists the reported companies as everywhere.
- **The models chapter** says the split once as its finding (above); B0 and v0 are introduced next ("B0, each stock's own history", "v0, the linear model"); the paragraph after says that the sealed years are scored once with a model fitted only on the earlier years, and, in the live paragraph, that both predictors were frozen on one day (said only there) and that v0 was refitted on every report up to the day before its freeze, so every live prediction is for a report it had not seen. Years and freeze day come from the payloads.
- **The market's guess.** The chapter's finding is the heatmap's. One plain sentence ("An option's price shows how big a move traders are paying for.") comes before the figure; after it, the comparison of what options priced (the straddle's total move to the first expiry after the report) with the earnings-day move itself, and one method paragraph; how an implied move is worked out is in the figure's note.
- **Sources table.** Three columns, every row with all three cells: Dataset (the source on the sub-line), "Rows on file" and "Files"; numbers tabular and right-aligned on a shared edge. The same on `/health`.
- **Limits.** Each item's lead phrase is in medium weight; where a count differs from the scoreboard's by scope, both are said ("2 of the 19 scored reports (1 of them among the 15 compared)"); the closing link keeps its last three words together.
- **Loading.** The chapters' words (headings, prose, links) are in the story route's chunk and in the page from the first render, so find-in-page, print, the reading order and a screen reader meet them all. What loads as the reader nears is behind them: each chapter's payloads for its computed sentences (a flat bar of the sentence's usual length, hidden from assistive technology, holds the place), and each figure's code (a chunk of its own, within six tenths of a screen of the viewport, in pixels from the viewport's height; the break at once). The first Tab key anywhere, focus entering the story and `beforeprint` load every figure and payload, so the keyboard meets every figure's "View as table" button in its place; `npm run smoke` tabs through the page at 100 ms a key and fails unless focus reaches all nine buttons and then the Limits link. A figure holds the room it will take while it loads (`styles/story-heights.css`, measured on the real payloads; `npm run smoke` fails when a drawn figure's height is more than a line of text from its reservation, at 390 and 1440 px). First-load JS for `/` with the break drawn is about 167 kB gzip (budget 180 kB; the chapters' words and sentences are in it now).
- **Time split and the question.** The split's title says only how the history divides by time ("The history splits by time: 5,129 reports before 2022, 752 in 2022 and 2023, and 1,137 from 2024 on, held back."), and its note says how many of those reports the models are fitted and compared on (4,762 and 735: a report without enough earlier history is neither fitted nor scored). The question's finding counts those fitted and compared reports, with the years they span, from the events.
- **Sentences about now** carry the copy's day ("As of {day}: ") when the figures are not live, and the Limits sentence about few reports reads as past once the live window is over.
- **Dates** in every computed sentence and title use `nbDay` (a day never breaks across lines) and carry their year when it is not the current one (`lib/dayYear.ts`).
