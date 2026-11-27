# V1 chart kit (step F1)

The site's charts. Rules for all charts are in
[app/web/DESIGN.md](../../app/web/DESIGN.md) section 6; this file says which charts exist, what
question each answers and how each is drawn. A chart is done when it is right first and handsome
second: every position is produced by one tested scale, every aggregate matches a recomputation from
the API payload, and it reads at 360 px.

## Shared anatomy
Every chart is a React component in `app/web/src/charts/`, a pure function of `(data, width)`, drawn in
SVG at the container's real width (text in CSS pixels), wrapped in the `Figure` primitive:

1. **Title**: the finding, computed from the data by a pure function in `charts/findings.ts` with unit
   tests for each branch (including the "too few to say" branch). On the story, where each chapter's
   own finding is its one claim, a figure's title is a caption (`titleStyle="caption"`, set for every
   figure of the story by `FigureTitleStyleProvider`): the sans at 1.0625rem, medium weight, in ink, at
   the 34rem measure, still the figure's heading element. Where the chapter's finding and the figure's
   title would say the same thing, the chapter keeps the finding and the caption says something more
   specific. Every other page keeps the serif title at 1.5rem. A number stays with its noun ("4.2
   times", "19 reports") in every title, subtitle and note.
2. **Subtitle**: one plain sentence on how to read it.
3. **Marks**: colour and shape by entity (B0 blue circle, v0 vermillion square, options green
   diamond, realized ink bar). The three claim marks have equal area (about 56 square px: circle
   8.5px across, square 7.5px, diamond 10.6px corner to corner), the same in the legend as in the
   chart, with a 1px ground-colour outline. The realized bar is 2px wide with no outline; an
   unconfirmed outcome is a 5px-wide hollow bar. Outcome drawn last. A picked mark gets a ring.
4. **Axes**: magnitude axes start at zero; 3-5 hairline gridlines; tick labels in `--ink-3`, 12px;
   units stated once in the axis title or subtitle, not on every tick.
5. **Source note**: what was measured, the unit, the as-of date (`data_as_of`), provisional status. The
   order under every figure is: the picture, "View as table", then one note (a chart's own notes about
   its data are part of it, never a paragraph between the picture and the button).
6. **Table view**: the same data as a `Table`, one toggle away; the toggle reads "View as chart"
   while the table is open. Dates and numbers never wrap, text columns wrap, nothing is cut, and a
   table that scrolls shows its edge fade.
   Table-view rules: a chart's table view never scrolls sideways. Each table has a fixed set of
   essential columns that fits at 320px, and optional columns that appear only where there is room;
   a column that does not fit is dropped, not scrolled to. Dates, flags and counts that are not the
   point of the table live as a 12px sub-line in the row's first cell ("Nov 12, before open";
   "not confirmed"; "filed a day later"; "frozen for the live test"; "8 reports"), never in a column
   of their own. An interval is one column ("-0.115 to +0.049"), never two. A value that is the same
   on every row (735 reports) goes in the note under the table, not in a
   column. Rows share one vertical padding and a minimum height of about 3rem and grow only when
   their own content needs a second line; a sub-line sits directly under its label, on one line.
   Numeric columns have one fixed width and at least 16px between them; the label column takes its
   content's width and the numeric block follows it directly (the table does not stretch to push
   numbers to the far edge); headers are at most two lines. A second table has its own one-line
   heading. In the ledger table the sub-line leads with the reaction day in the chart's format
   ("Fri, Nov 13"), so the table reads in the same order as the chart, followed where it differs by
   the report day and session; one wording for each flag at every width.
   Essential columns: ledger = ticker, realized, B0, v0, options (lock time from 768px); scoreboard =
   predictor, average on the common set, average on its own reports, its own report count; running
   error = day, B0, v0, options; baseline = model, difference, interval, p (unadjusted) (below 360px
   the interval moves to a second line in the difference cell).
6a. **Width**: every figure (chart and its table view) uses one figure measure, 45rem, starting on
   the plate's left edge. Only figures marked wide in this file (event field, heatmap) use the plate.
6b. **Labels on the plot**: end labels and direct labels carry a ground-colour halo, never touch an
   axis line, a tick label or each other (14px minimum line spacing). End labels sit wholly inside a
   right margin reserved for them (the plot stops short of it); they never straddle the plot's edge.
   Axis ticks use the same number of decimals throughout.
7. **States**: skeleton with the chart's real structure, empty, error. Missing values are drawn as
   missing.
8. **Interaction**: nearest-mark picking (d3-delaunay or bisect), 24px minimum hit area, a readout
   line under the title (not a floating tooltip) that shows the picked row; press-and-hold scrubs on
   touch; arrow keys move the pick; nothing depends on hover. The hint in the empty readout matches
   the device ("Tap a row to read it." on touch; the keyboard sentence only where a keyboard is
   likely). A readout never says the same thing twice. The readout band has one fixed height at each
   width, so picking never moves the chart under the pointer, and it earns that height: at rest it
   holds the legend and the one-line hint; when a mark is picked the readout replaces them. A readout
   is at most four short lines (about 120px at 390px): what was picked; when (report day, session,
   and the lock time with its seal on the same line); the values on one grid; and, only when needed,
   one short note in words a reader outside finance knows (no "8-K", "filed", or "calendar" on its
   own): "Scheduled to report after close on Wed, Nov 11; the results came a day later, so the move is
   measured on Fri, Nov 13." / "No official filing was found, so the day comes from the earnings
   calendar." When a note is present the "when" line shows the day the results actually came, so the
   dates on screen never appear to disagree, and the note does not say that day again (with it, the
   readout ran to 156px at 320px). An empty state has no
   hint. Where a chart has no legend the hint sits at the bottom of the band, next to the chart.
   A chart with a readout band opens with a sensible default pick (ledger: the newest report;
   running error: the latest day; baseline: the closest model; the break: the newest scored
   report), so the band is never an empty slot. The keyboard instructions live in the chart's
   accessible description, not in the visible flow.

Percent values are fractions in the API (0.062 = 6.2%). Format with one decimal in charts and tables,
two in headline scores. "Points" means percentage points of move.

Tests per chart: (a) scale domain/range and mark coordinates for a small fixture, to the pixel;
(b) the finding sentence for each branch; (c) the table view equals the input rows; (d) screenshots
at 360, 768 and 1440 px in both themes on real data from the API fixture
(`app/web/src/charts/__fixtures__/*.json`, copied from the v1 static payloads and dated).

## The charts

### 1. Ledger strip — "how did each call compare with what happened?"
- Data: `live.reports`. One row per report, newest reaction day first. Each new day starts with a
  full-width label row ("Wed, Nov 11") on the ground colour: gridlines and the axis line do not pass
  through label rows, so a label never collides with them.
- x: size of the move, 0 to the next multiple of 5% above the largest value shown.
- Per row (36px tall): a hairline range from the smallest to the largest of the values present; the
  three claims each in its own fixed lane so they can never hide one another (B0 8px above the row's
  centre line, v0 on it, options 8px below, at every width); the realized bar (2px wide, spanning
  all three lanes) drawn last with no ground-colour outline, so a claim that ties the outcome still
  shows on both sides of the bar; its value at the right in bold. One axis (top) when there are six
  rows or fewer; top and bottom otherwise. Legend labels are short ("B0", "v0", "Options",
  "Realized") so the legend sits on one line at 390px; the unconfirmed-bar note appears only when the
  data has one.
- Not yet scored: claims only, value column shows a dash and the row is at full contrast (a pending
  prediction is the point of the test). Scored but unconfirmed (`confirmed: false`): the realized bar
  is outlined, not filled, and the row carries the basis note in the table view.
- Locked time shown with the `Seal` primitive in the readout and the table view.
- When a report was filed on a different day from the calendar's (`reaction_day_filed` differs from
  `reaction_day_expected`), the readout and the table say so in words: "Calendar said Wed, Nov 11,
  after close; filed a day later; reaction day Fri, Nov 13." A reader must never see a reaction day
  that does not follow from the report day shown.
- While a row is picked the readout carries the values; the static legend is hidden so the key is
  not shown twice.
- Finding: "In {k} of {n} scored reports the stock moved more than options had priced.", where n
  counts the scored reports that have an options estimate. If some scored reports lack one, say so:
  "In {k} of the {n} scored reports with an options estimate, the stock moved more than options had
  priced." If reports are scored but none has an options estimate: "{s} reports are scored. None has
  an options estimate to compare." With nothing scored: "{m} predictions are locked. None has been
  scored yet." The title's counts always agree with the rows drawn.
- The picked row is marked by the surface band alone, on every page that draws the ledger: no outline or capsule round it.
- Phone: ticker column 52px, no date column (the day label rows carry it).

### 2. Scoreboard — "who is closest so far, like for like?"
- Data: `live.scoreboard.common` (and `.own` in the table view).
- Three rows sharing one zero-based axis (0 to the next nice bound above the largest score), in the
  fixed order B0, v0, options while fewer than 20 common reports exist (an order by score would imply
  a ranking) and best first from 20 on. Each row has the entity mark and its name at the left ("B0, each stock's own history"), a hairline from
  zero to the mark at its value, and the value at the right in the serif at 2rem with two decimals
  and "pts". This is the standard form for ranking a few magnitudes against zero and needs no
  colour-matching. No separate stat row above it.
- Under 20 common reports nothing is ranked: no "best" styling, and the finding says "Too early to
  rank: on the {n} reports all three called, {leader} is closest." The note under it says the site
  ranks only from 20 common reports, a display threshold and not one of the test's rules. From 20
  on: "On the {n} reports all three called, {leader} has the smallest average miss." The scoreboard
  has no readout band: its three rows already carry their values.
- Always shows n, the excluded reports (count, with names in the table view) and `n_unconfirmed`. These
  go in the figure's one note under "View as table" (with the definition of the measure), never in a
  paragraph between the picture and the button.

### 3. Running error — "how has that changed as reports came in?"
- Data: `live.running_error`.
- x: the trading days of the live window in order (all of them, so the remaining days are visible
  as empty room); y: cumulative mean miss in points, from zero.
- Three lines, each labelled at its last point (no legend), with an end mark. At 480px and wider a
  mark at each day that added a report; below that, lines and end marks only. Straight segments
  between days that added a report.
- Plot at least 240px tall. Below 480px the x axis covers the days that have data plus two empty
  ones, and the subtitle says how far the test has run ("9 of 27 trading days"); wider, it covers the
  whole window. A tick and a date at each Monday and, where it clears them, at the first data day (a
  Monday is never dropped for it); the axis title is "Trading days" (as on the implied history).
- No shading over the plot. Until n reaches 20 the note under the figure says "Too few reports to
  rank until there are 20."
- End labels stand 16px from their last mark, clear of the pick's ring, and at least 14px from each
  other. The pick is the rings on the lines and a 2px tick on the axis, not a line through the plot.
- With no scores yet: one in-plot sentence ("No scores yet"), no invented axis.
- A predictor with no score on a day is a gap in its line, never a zero. A scored day outside the
  session list is an error state, not a silent omission.
- Finding: with nothing scored, "Scores begin after the first reports are in." (never when the chart
  shows scores). Under 20 common
  reports the title says what the lines show without ranking anyone, and never repeats the
  scoreboard's sentence: "After {n} reports the three averages are within {gap} points of each
  other." ({gap} = largest minus smallest cumulative average on the last day; the note says there are
  too few reports to rank). From 20 on: "{leader} has had the smallest average miss since {day}." or,
  if the leader changed on the last day, "{leader} moved ahead on {day}."

### 4. Gap path — "what does an earnings day look like on a price chart?"
- Data: `companies/{ticker}.price_paths` (closes for days -20..+5, pre-report close = 100).
- A line from day -20 to day -1, a visible break, then day 0 to +5. The break is the subject: a
  vertical bracket between the day -1 and day 0 closes labelled with the signed move ("-6.2%").
- A band of plus/minus one typical daily move (sigma20 at the event, as percent of 100) around the
  pre-report level, so the gap is seen against an ordinary day.
- y is an index, so it does not start at zero: the axis title says "Close, pre-report close = 100".
- Used singly in the story and as small multiples (two columns on a phone, four on desktop) on the
  company page for the last eight reports. The multiples read as one figure: one y-axis title ("Close,
  last close before the report = 100"), y labels once per row of panels in a gutter at the left, day
  labels ("−20", "0", "+5") once under the bottom row with one caption ("Trading days from the report"),
  and a 1px ink frame on the selected panel that clears every label. Each panel's date label carries its
  year when the reaction day is not in the current year. The break is a gap of at least 6px between day
  −1 and day 0 (the segment between them is not drawn) with the bracket standing in it; the bracket's
  label sits on the side with the most room and has a ground-coloured halo. The typical-day band is
  filled with `--hair`.
- Shared y range of the multiples: symmetric about 100, half-width = the larger of 1.5 times the largest
  move among the reports and the 90th percentile of the paths' excursions (the farthest each path
  strays from 100), capped at 2.5 times the largest move; at most two gridlines either side; a path
  beyond the window is clipped at the panel's edge. (One wandering pre-report path can no longer flatten
  every bracket: PANW's 60 to 140 path with a largest move of 9.3% gives a window of about ±23.) Single
  charts each fit their own range, and the axis note says so.
- Finding (single): "{Company} moved {x}% on {day}, {r} times its typical day." Finding (multiples):
  "{Company}'s last eight reports moved it {median}% at the median, from {min}% to {max}%."

### 5. Event field — "what does the whole history look like?"
- Data: `events` (about 7,000 rows).
- x: year, 2004 to 2026; y: size of move from 0 to the 99.5th percentile rounded up, with larger
  values drawn on a clearly marked top rail and counted in the note.
- One dot per report, drawn on canvas (SVG for axes and overlays), `--ink` at low opacity, jittered
  within its year by a seeded, deterministic amount.
- Overlays: the median and 90th percentile per year as two lines labelled at the right; the three
  splits as labelled spans along the top (train to 2021, validation 2022-2023, test 2024-2026).
- The splits are named "Train", "Validation", "Test" on one baseline at every width; where the full
  names would touch they shorten ("Valid.", at 320px), never move to a second row.
- Control: all / tech / non-tech. Marks keep their place; the others fade to 15%.
- It opens on the newest full calendar year (the data's own year is partial), picked as a band one year wide
  behind the dots in `--hair`, with a short tick on the axis: never a line through the plot, and a band one year wide is too narrow to read as the span of the test years.
- Finding: "A typical earnings-day move is {median}%. One report in ten moves more than {p90}%."
- Phone: years every five on the axis; the canvas uses device pixel ratio up to 2.
  Below 480px the dots are smaller and fainter, and the median and 90th-percentile lines carry a 2px
  ground-colour casing, so the lines stay readable over the mass of dots in both themes.

### 6. Tech versus non-tech — "do technology names move more?" (H2)
- Data: `events`, aggregated in the client.
- Two rows sharing one x axis (size of move, 0 to the 99th percentile): each a histogram of 1-point
  bins drawn as thin bars in `--bar` (`--ink-2`; in dark a step quieter, `--ink-3`, so they do not
  outweigh the text), with the median as an ink tick labelled with its value and the 90th percentile
  as a lighter tick.
- No bar is picked at rest (a default pick sat on the median tick and read as a bug): the readout band
  states the two medians and the 90th percentiles. A pick replaces them.
- Finding: "Technology names move {a}% at the median, non-technology {b}%."
- Uses train and validation years only if a model claim is attached; as a description of moves it
  uses all years and says so.

### 7. Error against the baseline — "did any model beat the stock's own history?" (H1)
- Data: `validation.regression` and the paired t-test rows of `validation.tests`.
- A forest plot. One row per model, sorted by error. x: difference in mean absolute error from B0
  in points, on a diverging axis centred on a labelled zero line ("Same as baseline"), with "Better"
  and "Worse" at the two ends of the axis; gridlines run the full height of the plot.
- At 768px and wider: the model's name in a column at the left, its dot and interval on the same
  line, and a "p-value" column at the right under its own header. Below 768px: the name sits 6px
  above its own dot, rows are at least 20px apart and separated by a hairline, p-value at the right.
- Mark: a dot at the mean difference with a horizontal 95% interval (`ci95_low`, `ci95_high`). When
  no interval is available, the dot stands alone, the subtitle drops its sentence about the line,
  and a note says "95% interval not available for these models."
- One decimal convention for the difference everywhere (title, readout, table): two places, "0.03
  points"; the readout reads "−0.03 points; 95% interval −0.12 to +0.05". The "p (unadjusted)" header is
  there at every width (on a line of its own under the other headers when the rows are stacked), and the
  picked row's band is drawn under the gridlines and the zero line, which run through it.
- Marks are `--ink`; the frozen model's row is labelled "frozen for the live test" on one line.
- A model counts as beating the baseline only if its interval lies wholly left of zero and its
  paired t-test p-value (`p_value`) is below 0.05. The course trim removed the Holm adjustment, so
  the source note says the p-values are unadjusted and the comparison is exploratory.
- Finding, in the axis's unit: if no model meets that test, "No model beats the baseline on
  validation. The closest, {model}, is {d} points better (p = {p})."; otherwise name the models
  that do. A relative figure ("1.0% lower average miss") may appear in the
  subtitle, never in the title. Name the model in words ("the linear model on v0 features"), not as
  a comma-separated label. The p-value column is headed "p (unadjusted)". The zero line is drawn in `--hair-strong`, heavier than the gridlines.

### 8. Implied-move heatmap — "where was the market expecting a move?" (flat twin of the 3D surface)
- Data: `surface`.
- Rows: companies in the payload's order, in three labelled groups (reported, reporting soon, the
  rest); columns: trading days. Cell colour: `h_norm` on the five-step sequential ramp
  (`--seq-0`..`--seq-4`, in `palette.json`), thresholds fixed at 2, 4, 6, 9 percent a day and shown
  in a stepped legend with those numbers: the ramp on one row (five equal swatches, each with its
  threshold under it) at every width, and the three special keys (report day, Cboe's theoretical
  values, no value) on a second. In dark the lowest step is clearly lighter than the ground and
  clearly not the hatched no-value cell. Column heads are "Nov 4" in full where each has room, and
  at 320px "Nov 4", "5", "6", "9" with at least 6px clear between neighbours.
- A cell from Cboe's theoretical values carries a small corner notch; a null cell is hatched with its
  reason in the readout. The session of each company's report is marked with an ink tick on the
  cell's top edge.
- Phone: the first two groups only, with "show all 110" below; row height 20px, ticker labels 12px.
- Finding, in plain words, saying exactly what was measured: "For {k} of the {n} companies that have
  reported, options priced a bigger daily move at the last close before the report than on the first
  session after it, typically {r} times as big." ({r} is the median ratio over the same {k}
  companies.) Never "stood highest" or "level" without saying of what, and never a comparison
  against the whole row: the grid begins on Nov 4, so "highest of the window" is not meaningful.
- A cell with no value says why in plain words in the readout ("No usable option quote in either
  snapshot that day."), never the pipeline's raw reason codes.
- The table view lists the same companies the chart shows, or says above the table which subset it
  lists and why ("19 of 110: the companies that have reported").

### 9. Implied history — company page
- Data: the company's `surface` row.
- A line of `h_norm` by session from zero, nulls as gaps. The report session is a 1px ink dashed rule
  with its label, never on the y axis (the first session is inset). The pick is the ring on its point
  and a short tick across the axis, never a full-height line, so the two are never confused. With one
  session to expiry the readout does not print the same number twice. A missing value's reason is one
  plain sentence by class, never the pipeline's text.
- Finding: "Options priced {peak}% a day before the report and {after}% after it." or, before the
  report, "Options priced {now}% a day at the last snapshot, {day}, up from {then}% on {day}." (past
  tense: the last snapshot may be days old).

### 10. The break — the story's opening (wide)
- Question: "what happened on this company's earnings day, against what each source expected?"
- Data: one scored report from `live.reports`: `price_path` (closes for trading days -20 to +3 around
  the reaction day, indexed to the last close before the report = 100), `sigma20_preclose`,
  `results_day`, `results_session`, the three predictions, `realized`.
- x: trading days, evenly spaced on each side of a gap that stands for the report; the axis is drawn
  broken there. y: the indexed close; it does not start at zero, and the axis title says
  "Close, day before the report = 100". The y range is symmetric around 100 and tight to the data
  and the brackets.
- **The outcome is the heaviest thing on the page, and only the outcome is ink; the landing is the
  strongest mark.** The price line is ink and runs to day -1, ending in a 5px dot at 100. At day 0 a 4px
  ink stroke drops (or climbs) from 100 straight to the landing, where a 10px ink dot starts the line
  again; it continues in ink through whatever later days exist. One ink hairline runs at the landing
  level from the landing leftwards across the three bracket slots, so a reader sees at a glance
  whether the price landed inside each bracket. Beside the stroke, the signed move in the serif
  ("-2.7%"). The faint ticks from the bracket ends are gone. Later closes that were never collected
  are simply absent, and the source note says the price files end at the reaction day for most
  reports.
- **The claims are quieter and never move.** In the gap, three brackets centred on 100 in fixed
  slots, always history, model, options from left to right: a 1.5px line in the entity colour from
  100 minus the predicted move to 100 plus it, with the equal-area entity mark at each end. A missing
  prediction is a dashed empty slot labelled "no prediction" (and named in the caption).
- Labels are words with the sign and unit at every width, directly above the top mark, with a ground
  halo: "History ±6.5%", "Model ±8.0%", "Options ±7.4%" (never "Opt", never a bare number); on a phone
  the name over the size. The codes B0 and v0 are introduced in the models chapter, not here.
- No legend: the labels are direct.
- A band of one typical day (`sigma20_preclose`) either side of 100 before the report, in `--hair`
  (the same token in every chart, in both themes); no caption inside the plot.
- The figure's title is a caption that frames one example: "The latest of {N} scored reports:
  {Company} {fell|rose} {x}% on its earnings day. Options had priced ±{o}%, its own history ±{h}% and
  the model ±{m}%." Stepped to another report: "Report {i} of {N}: ...". A source with no prediction
  is left out of the sizes and named ("The model made no prediction."); the day is said to come from
  the calendar when no filing confirms it.
- One how-to-read sentence: "The line stops at the report. Each bracket is the move a source
  expected, either way; the ink stroke is where the price landed." From 768px it sits under the
  caption, above the plot; on a phone under the plot.
- Above the plot, one quiet row: Previous (a text-style button, a 44px target), "{Company}, report {i}
  of {N}" (the company linked), Next; and under it one line: "Results came {day}, {session}." with the
  lock seal ("Locked {moment}"). A note for a results day that is not the report's day goes in the
  figure's note. Buttons and swipe and arrow keys step by reaction day; it opens on the newest. No
  double hairlines and no reserved empty band above the plot.
- First screen: at 390 x 844 the landing value's label is wholly on the first screen; at 1440 x 900
  the whole plot, its x axis included, is (checked in `scripts/shots.mjs`). The plot is 240px tall wide
  and 230px on a phone.
- Motion: on first render and on each step the line draws to the release, then the ink stroke falls
  to the landing, once, about 600 ms, then rests. Under reduced motion it appears complete.
- Phone: days -5 to +3; three narrow slots with the name over the size; the room after the landing is
  the width of this report's own signed move.
- Table view: the picked report's row as in the ledger table, plus the closes.

## Not possible yet (needs pipeline output)
- Predicted against actual scatter and per-report validation errors: `src.evaluate` writes summary
  tables only.
- ROC curve with a movable threshold: only the AUC is written.
These stay out of the site until the pipeline writes per-report validation predictions.

## Picking
A pick is a ring or a band plus a tick on the axis, never a line through the plot (DESIGN.md section 6). A pick needs the pointer within 24px of a mark (clicking empty room picks nothing). Marks that share
a position are all reachable by pointer: the readout lists every mark at that position.

## Data follow-ups for F1
- `validation.tests`: add `ci95_low`, `ci95_high` for paired t-test rows, derived from the published
  `mean_diff`, `p_value` and `n` (no model is refitted).
- `companies/{ticker}.price_paths`: include `sigma20` at each event.
- `surface`: expose the session index of each company's report and its group (reported, soon, rest).
- `meta.live_window`: expose the list of session dates, so the client does not derive the calendar.
- `live.reports[]`: add `price_path` (closes for trading days -20 to +3 around the reaction day,
  indexed to the pre-report close = 100, null where a bar is missing), `sigma20` at the report, and
  the day and part of day the results came (`results_day`, `results_session`) derived by the
  project's own calendar rules from the filing time.
- `validation`: flag the row of the model frozen for the live test, and map live model ids to it.
