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
   tests for each branch (including the "too few to say" branch).
2. **Subtitle**: one plain sentence on how to read it.
3. **Marks**: colour and shape by entity (B0 blue circle, v0 vermillion square, options green
   diamond, realized ink bar). 1px ground-colour outline on the claim marks, none on the realized
   bar. Outcome drawn last.
4. **Axes**: magnitude axes start at zero; 3-5 hairline gridlines; tick labels in `--ink-3`, 12px;
   units stated once in the axis title or subtitle, not on every tick.
5. **Source note**: what was measured, the unit, the as-of date (`data_as_of`), provisional status.
6. **Table view**: the same data as a `Table`, one toggle away.
7. **States**: skeleton with the chart's real structure, empty, error. Missing values are drawn as
   missing.
8. **Interaction**: nearest-mark picking (d3-delaunay or bisect), 24px minimum hit area, a readout
   line under the title (not a floating tooltip) that shows the picked row; press-and-hold scrubs on
   touch; arrow keys move the pick; nothing depends on hover.

Percent values are fractions in the API (0.062 = 6.2%). Format with one decimal in charts and tables,
two in headline scores. "Points" means percentage points of move.

Tests per chart: (a) scale domain/range and mark coordinates for a small fixture, to the pixel;
(b) the finding sentence for each branch; (c) the table view equals the input rows; (d) screenshots
at 360, 768 and 1440 px in both themes on real data from the API fixture
(`app/web/src/charts/__fixtures__/*.json`, copied from the v1 static payloads and dated).

## The charts

### 1. Ledger strip — "how did each call compare with what happened?"
- Data: `live.reports`. One row per report, newest reaction day first; a day label when the day
  changes.
- x: size of the move, 0 to the next multiple of 5% above the largest value shown.
- Per row (36px tall): a hairline range from the smallest to the largest of the values present; the
  three claims each in its own fixed lane so they can never hide one another (B0 8px above the row's
  centre line, v0 on it, options 8px below, at every width; marks 8px, so lanes never touch); the
  realized bar (3px wide, spanning all three lanes) drawn last with no ground-colour outline, so a
  claim that ties the outcome still shows on both sides of the bar; its value at the right in bold.
- Not yet scored: claims only, value column shows a dash and the row is at full contrast (a pending
  prediction is the point of the test). Scored but unconfirmed (`confirmed: false`): the realized bar
  is outlined, not filled, and the row carries the basis note in the table view.
- Locked time shown with the `Seal` primitive in the readout and the table view.
- Finding: "In {k} of {n} scored reports the stock moved more than options had priced." With n = 0:
  "{m} predictions are locked. None has been scored yet."
- Phone: ticker column 52px, no date column (the day label rows carry it).

### 2. Scoreboard — "who is closest so far, like for like?"
- Data: `live.scoreboard.common` (and `.own` in the table view).
- Three `Stat`s in one row (B0, v0, options), each the mean miss in points with two decimals, sorted
  best first, plus a single horizontal axis under them from 0 to the largest score with the three
  marks placed on it, so the gaps between them can be seen at their true size.
- Under 20 common reports nothing is ranked: no "best" styling, and the finding says "Too few to
  rank: {n} of the 20 reports needed. On those {n}, {leader} is closest." From 20 on: "On the {n}
  reports all three called, {leader} has the smallest average miss."
- Always shows n, the excluded reports (count, with names in the table view) and `n_unconfirmed`.

### 3. Running error — "how has that changed as reports came in?"
- Data: `live.running_error`.
- x: the trading sessions of the live window in order (all of them, so the remaining days are visible
  as empty room); y: cumulative mean miss in points, from zero.
- Three lines with a mark at each day that added a report; each line labelled at its last point (no
  legend). Lines are stepped only if a day adds no report; otherwise straight segments between days.
- The region before n reaches 20 carries a quiet "too few to rank" label along the top; no shading
  heavier than `--surface`.
- Finding: with fewer than two days, "Scores begin after the first reports are in."; otherwise
  "{leader} has had the smallest average miss since {day}." or, if the leader changed on the last
  day, "{leader} moved ahead on {day}."

### 4. Gap path — "what does an earnings day look like on a price chart?"
- Data: `companies/{ticker}.price_paths` (closes for days -20..+5, pre-report close = 100).
- A line from day -20 to day -1, a visible break, then day 0 to +5. The break is the subject: a
  vertical bracket between the day -1 and day 0 closes labelled with the signed move ("-6.2%").
- A band of plus/minus one typical daily move (sigma20 at the event, as percent of 100) around the
  pre-report level, so the gap is seen against an ordinary day.
- y is an index, so it does not start at zero: the axis title says "Close, pre-report close = 100".
- Used singly in the story and as small multiples (shared y range per company, two columns on a
  phone, four on desktop) on the company page for the last eight reports.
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
- Control: all / tech / non-tech. Marks keep their place; the others fade to 15%.
- Finding: "A typical earnings-day move is {median}%. One report in ten moves more than {p90}%."
- Phone: years every five on the axis; the canvas uses device pixel ratio up to 2.

### 6. Tech versus non-tech — "do technology names move more?" (H2)
- Data: `events`, aggregated in the client.
- Two rows sharing one x axis (size of move, 0 to the 99th percentile): each a histogram of 1-point
  bins drawn as thin bars in `--ink-2`, with the median as an ink tick labelled with its value and
  the 90th percentile as a lighter tick.
- Finding: "Technology names move {a}% at the median, non-technology {b}%."
- Uses train and validation years only if a model claim is attached; as a description of moves it
  uses all years and says so.

### 7. Error against the baseline — "did any model beat the stock's own history?" (H1)
- Data: `validation.regression` and the paired t-test rows of `validation.tests`.
- One row per model, sorted by error. x: difference in mean absolute error from B0 in points, on a
  diverging axis centred on a labelled zero line ("same as baseline"); left is better.
- Mark: a dot at the mean difference with a horizontal 95% interval (the API supplies `ci95_low` and
  `ci95_high` for paired t-test rows; if absent, draw the dot alone and print the p-value at the
  right). The row's p-value is printed at the right in every case.
- Marks are `--ink`; the frozen model's row is labelled "frozen for the live test".
- Finding: if no interval excludes zero, "No model beats the baseline on validation. The closest,
  {model}, is {d}% better (p = {p})."; otherwise name the models whose interval lies left of zero.

### 8. Implied-move heatmap — "where was the market expecting a move?" (flat twin of the 3D surface)
- Data: `surface`.
- Rows: companies in the payload's order, in three labelled groups (reported, reporting soon, the
  rest); columns: sessions. Cell colour: `h_norm` on the five-step sequential ramp
  (`--seq-0`..`--seq-4`, in `palette.json`), thresholds fixed at 2, 4, 6, 9 percent a day and shown
  in a stepped legend with those numbers.
- A cell from Cboe's theoretical values carries a small corner notch; a null cell is hatched with its
  reason in the readout. The session of each company's report is marked with an ink tick on the
  cell's top edge.
- Phone: the first two groups only, with "show all 110" below; row height 20px, ticker labels 12px.
- Finding: "All {n} companies that reported stood highest at their last close before the report, at
  a median of {r} times their level afterwards." (computed; if not all, say how many of n).

### 9. Implied history — company page
- Data: the company's `surface` row.
- A line of `h_norm` by session from zero, the report session marked with a vertical hairline and
  label, nulls as gaps.
- Finding: "Options priced {peak}% a day before the report and {after}% after it." or, before the
  report, "Options are pricing {now}% a day, up from {then}% on {day}."

## Not possible yet (needs pipeline output)
- Predicted against actual scatter and per-report validation errors: `src.evaluate` writes summary
  tables only.
- ROC curve with a movable threshold: only the AUC is written.
These stay out of the site until the pipeline writes per-report validation predictions.

## Data follow-ups for F1
- `validation.tests`: add `ci95_low`, `ci95_high` for paired t-test rows, derived from the published
  `mean_diff`, `p_value` and `n` (no model is refitted).
- `companies/{ticker}.price_paths`: include `sigma20` at each event.
- `surface`: expose the session index of each company's report and its group (reported, soon, rest).
