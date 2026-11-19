# V1 design rules

The house rules for the site. They come from the approved design book (`design/book/index.html`) and
the decisions made on it: master the fundamentals first, make it feel like a website, charts must be right
before they are pretty, and nothing is added that does not carry meaning. Where a habit or a library
default disagrees with this file, this file wins.

## 1. What the site is
A research publication you scroll through: the experiment (can free data predict a Nasdaq-100 stock's
earnings-day move better than its own history and the options market?) told in chapters, each led by
one graphic, plus working pages (Live, Company, Data, Runs). First reader: the COMP-4112 grader.
Every screen answers "what is this and what does it show" in its first sentence.

## 1a. The one bold thing
The foundation is deliberately quiet, so the boldness is spent in exactly one place, taken from the subject itself.

**The break.** On a price chart, earnings day is where the line breaks and resumes at a new level, and
traders draw the move they expect as a bracket either side of the last price. That picture is the
whole experiment: three brackets (the stock's own history, the model, the options market) and where
the price actually landed. It is the opening of the story page, drawn large from real data, and the
reader steps through the scored reports to watch each one land inside or outside its brackets
(CHARTS.md, chart 10). The same break is the wordmark's mark and the favicon: two short strokes, the
second offset from the first.

Everything else stays quiet so that this carries. Consequences:
- No big-number hero, no stat row at the top of the story: the break is the hero, the verdict is a
  sentence.
- One orchestrated motion on the whole site: when a report is shown in the hero, its line draws to the
  release and breaks to the outcome once (about 600 ms; not under reduced motion). Nothing else moves
  unless the reader moves it.
- Rules are structure, never decoration: hairlines live inside tables and figures. There is no rule
  under a page title; space separates the title block from the content.
- The mono face stays for tickers, commit hashes, and literal code (a job's command and its output on
  the operator page); it is never used for labels, dates or
  numbers.
- 3D is not the hero. A 3D version of anything ships only if it shows what the flat chart cannot.

## 2. Order of work
1. Type, colour, spacing and layout correct at 320, 360, 390, 768, 1024, 1440 and 1920 px, light and
   dark (320 is the floor: nothing may be cut or overflow there).
2. Charts that are accurate, legible and good-looking with real data.
3. Interaction and scroll behaviour.
4. 3D, only for graphics whose third dimension is data.
Never start a later step on a screen whose earlier steps are not done.

## 3. Colour (tokens only; no literal colours in components)
Tokens live in `src/styles/tokens.css`, generated from `design/book/palette.json` (OKLCH source,
contrast-checked by `design/book/palette.py`).

| Token | Light (Porcelain) | Dark (Vault) | Use |
|---|---|---|---|
| `--bg` | #F8FAFD | #070E1B | page ground |
| `--surface` | #F0F3F7 | #0E1727 | bands, table header |
| `--raised` | #FFFFFF | #172032 | popovers, dialogs |
| `--hair` | #DBE0E8 | #2B3446 | hairlines, gridlines |
| `--hair-strong` | #BDC5D0 | #434D60 | axis lines, strong rules |
| `--control` | #828B9B | #6A7588 | borders of buttons, inputs and other controls (at least 3:1) |
| `--ink` | #0F192C | #EDF0F6 | text, the realized move |
| `--ink-2` | #455063 | #ACB5C3 | secondary text |
| `--ink-3` | #646E7F | #7F8A9B | tertiary text, axis labels |
| `--gilt` | #C09840 | #DDB45E | locked/sealed marks only (fills and lines) |
| `--gilt-ink` | #7F5C15 | #E4BF72 | gilt as text |
| `--b0` | #006EAE | #61B2F4 | baseline B0 (circle) |
| `--v0` | #BC4D03 | #F78955 | model v0 (square) |
| `--implied` | #017F60 | #57D1A8 | options-implied (diamond) |
| `--real` | = ink | #F8FAFD | realized move (bar/tick) |
| `--alert` | #AF283D | #FB8087 | errors, late jobs (always with a word) |
| `--seq-0` .. `--seq-4` | #DCF1E8 #A8D7C4 #6CB69A #268E6E #006249 | #1B4234 #1F6150 #2A8C6E #4BBE98 #8BEFCB | sequential ramp, low to high, for the implied-move heatmap only |

Rules
- Neutrals carry about nine tenths of any screen. Dark is ink navy, never black.
- Gilt means "locked" and nothing else: the seal beside a locked prediction and its lock time. It never
  colours data, never fills large areas, and is not the focus ring (focus is a 2px `--ink` outline with a
  2px offset).
- A disabled control differs from its default by more than text tone (no border fill, reduced contrast
  on the whole control, `not-allowed` cursor).
- `--alert` always comes with a word, with one exception: the nav's mark on "Data" when a job is late (section 5). Its word is in the
  link's accessible name, and the lede on /health says which jobs are late. The triangle is the only shape that means
  "late", and it is not one of the four series shapes.
- Colour follows the entity everywhere: blue = B0, vermillion = v0, green = options, ink = realized.
  Shape repeats colour (circle, square, diamond, bar) so nothing depends on hue alone.
- The three claim colours have equal visual weight. The outcome is always the strongest mark.
- No gradients on text or marks, no glow, no glass, no coloured shadows.
- Theme: follow `prefers-color-scheme`, with a manual toggle stored locally. Both themes are first class.

## 4. Type
Families (self-hosted, variable): **Source Serif 4** (verdict sentences, large figures, chapter titles),
**Hanken Grotesk** (interface, body, tables, chart text), **JetBrains Mono** (tickers, commit hashes and
file identifiers only; dates and times are set in the grotesk with tabular figures).

- Scale, in rem only: 0.75, 0.8125, 0.9375, 1.0625, 1.25, 1.5, 2, 2.75, 4, 4.75. Nothing in between.
- Body 1.0625rem / 1.6. Running text is at most about 66 characters a line as actually set: use
  `max-width: 34rem` for body text (not `66ch`, which runs to 80+ real characters in this face).
  The measure follows the text size: 34rem at 1.0625rem, 30rem at 0.9375rem, 26rem for 0.8125rem
  notes and captions, so small text does not run to 90 characters.
  Small text never below 0.75rem.
- Page title 2.75rem, chapter/section title 2rem, figure title 1.5rem: a page title is always clearly
  larger than the section titles under it. Every route's page title (the not-found pages and a company's
  name included) is 2rem below 768px and 2.75rem from there.
- The lede under every page title is one thing on every route: the serif in full ink (never grey), 1.25rem
  below 768px and 1.5rem from there, at the 34rem measure (class `lede`, set by `Page`). It uses
  `text-wrap: pretty`, which mends only a paragraph's last lines; from 768px it balances instead, because
  there a bound number such as "3.58 percentage points" cannot fit after "the least:" and `pretty` leaves
  that line short in the middle of the paragraph. On the story page each chapter makes one claim, so the roles
  are: page title 2.75rem (2rem on a phone); the opening lede is the verdict, in full ink at 1.5rem
  (1.25rem under 768px), not grey; chapter title 2rem; the chapter's finding 1.5rem serif in ink (1.25rem
  on phones); a figure's title inside a chapter is a caption: sans, 1.0625rem, medium, ink, 34rem
  measure, still the figure's heading element. A company's name as a title is 2rem below 48rem (768px), so the
  longest word of a name ("Pharmaceuticals,") fits at 320px.
- `text-wrap: balance` on every heading, state title and figure title; `text-wrap: pretty` on notes and
  captions. Compound names never break ("Nasdaq\u2011100" with a non-breaking hyphen).
- Source Serif 4 uses its optical-size axis (`font-optical-sizing: auto`); display sizes regular
  weight, tracking -0.018em to -0.022em, `text-wrap: balance`.
- Figures in columns: `font-variant-numeric: lining-nums tabular-nums`, right-aligned, fixed decimals.
  Standalone figures: proportional lining. Negative numbers use U+2212. Percent values show one
  decimal in tables, two in headline scores.
- Sentence case everywhere. No tracked capitals, no eyebrow labels above headings, no single word in
  a headline set in a different weight, style or colour.
- Hierarchy by weight and space before size. More space above a heading than below it.

## 5. Layout
- Phone first. One page column for every route: a plate 45rem wide (the figure width) plus the side
  padding, centred in the viewport, with the wordmark, nav links, page title, text, every figure, every
  table and the footer sharing its two edges. Running text is held to its 34rem measure from the plate's
  left edge; nothing is wider than the plate (the break is plate width too). The side padding is the
  same on both sides at every width. A page's own side list (the story's chapter list) leaves the
  plate: from 75rem, where it fits beside the plate with a 2rem gap, it stands in the right margin of
  the viewport, and below that it is hidden. There is no rule under a title (1a): the title block and
  the content are separated by space (3rem; 2rem on the story).
- Nav: when a scheduled job is late (its latest start has no run; the Data page's own judgement, `jobsAlert` in `lib/pipeline.ts`), "Data" carries a small filled `--alert` triangle in the headroom of its last letter, absolutely placed inside the link so nothing moves, and the link's name gains the words ("Data, option snapshots late"); never for a skipped run that has since recovered (the Data page reports it), a job run by hand, one not known, a processed-data rebuild, or while the payload loads or has failed.
- Every page ends with the same quiet footer, identical on every route: what the project is in one
  line, the data's source and age (the `SourceBadge`), the build commit. It is pushed to the bottom
  of the viewport on short pages.
- Subtitles and ledes use the same 34rem measure as body text.
- Spacing scale in rem: 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4.5, 7. Side gutter at least 20px.
- Page scale. Every size is in rem, and the root font size is the page's one scale (base.css): the reader's default up to
  a 1440 x 900 window; then it grows with width and height, whichever is less, gently to 2560 x 1440 (19.6px, a 27-inch
  1440p screen) and faster to 2x at 3840 x 2160 (32px). A window 3840 wide at 1x is a 4K panel at 100% or a 40-inch
  screen read from further away, so at 2x the page takes the angle a laptop page does. A large screen shows the same
  layout as a laptop, larger and sharper; past the cap a wider screen adds margin, not size. Nothing is sized in px
  except hairlines, outlines and focus rings, and the text inside a chart's svg (base px that its viewBox scales,
  section 6); icons are rem. Breakpoints stay on the reader's default rem, so the layout changes where it always did.
- Hairlines separate; cards are not used for layout. Radius 2px on controls, 0 on plates.
- Touch targets at least 44px. Nothing depends on hover. Safe-area insets respected.
- No horizontal page scroll at any width; wide tables scroll inside their own container, and a
  scrollable table always shows it (an edge fade on the side with more content). In ledger tables the
  outcome column sits directly after the first column and both are frozen together, so the outcome is
  never scrolled away; scrolling cells are clipped at the frozen edge and never show through it.
  At every resting scroll position, including the very end, no column is left partly behind the
  frozen columns; a short fade at the frozen edge covers the moment of scrolling.
  Number columns never wrap; text columns wrap rather than force a column wider than the room beside
  the frozen columns.
- Grids of like things (stats, specimens) share one column grid across rows.
- Every data region has loading (skeleton that matches the final layout), empty, error and full states.
  On refetch keep the previous render; never flash a skeleton over data. A failure holds the room of the loading state it replaces (a lede or a
  chapter's sentence keeps the height of its skeleton, a page body its screen of height), so a page does not move when the answer is "no".

## 6. Charts (the core of the site)
Accuracy
- One scale per axis; every mark, tick and label is positioned by that scale. Unit-test the scale and
  the mark positions against known values.
- Magnitude axes start at zero. If an axis cannot, the title says so.
- Compare like with like. A score across models uses only the reports every model predicted, and the
  count is shown. Never average different sets side by side.
- Missing data is shown as missing (gap, hatch or dash), never interpolated silently.
- State what was measured, in which unit, on which date, from which source, under every chart.

Legibility
- The title is the finding, computed from the data (for example "In 11 of 19 reports the stock moved
  more than options had priced"). A plain subtitle says how to read the chart.
- Label marks directly where there is room; use a legend only when direct labels cannot fit.
- Three to five gridlines, hairline weight. Axis text in `--ink-3`, 0.75rem minimum on screen.
- Chart text is real text sized in CSS pixels: draw at the container's width (ResizeObserver), never
  scale a fixed viewBox down on phones. On a large screen a chart lays out in base px (its container's width over the
  page scale) and its viewBox scales it up by the page scale (`useChartWidth`), so it grows with the text around it and
  every label it measured still fits; its svg pins chart text to base px (`[data-chart]`). A canvas is backed at the
  screen's density (up to 3x, redrawn when it changes) times the chart's scale. A chart never lays out narrower than
  at the 320px floor (280px), so with a reader's large default font its scale is held to the room it has.
- Claim marks have equal area (circle 8.5px, square 7.5px, diamond 10.6px corner to corner) with a 1px
  outline in the ground colour so overlapping marks stay readable; the outcome is drawn last, without
  an outline, so it never covers a claim that ties it.
- A title never claims more than the chart can show: where a comparison is too early to rank, the
  title says so first. The title and the axis use the same unit.
- All figures share one width (45rem) unless the chart specification marks them wide. Hit targets at least 24px with nearest-point picking. Press-and-hold scrubs
  on touch.
- A pick is a ring on the mark or a band behind it, with a short 2px ink tick across the axis. It is never a line through the plot, so
  it cannot be read as a reference line. The typical-day band is `--hair` in every chart, in both themes.
- Under every figure the order is the picture (its key and controls included), "View as table", then one note; a paragraph never stands
  between the picture and the button.
- A chart's loading skeleton shows its real structure (axis, rows), not a blank block. A state
  (empty, error) replaces the figure title rather than repeating it.
- Every chart has an accessible name that states the finding and a "view as table" alternative.

Form (pick by the question, after the FT Visual Vocabulary)
- Deviation between claims and outcome per report: dot strip with range line (the ledger chart).
- Change over time: line. Distribution: dot/strip or histogram. Correlation: square scatter with the
  identity line. Ranking against a reference: dot with interval around a zero line.
- No pies, gauges, 3D bars, dual axes or sparklines standing in for content.

## 7. 3D
A 3D graphic exists only if its third dimension is data and a flat chart shows it worse. Each one has a
flat twin (the same data as a 2D chart) that is the default on small screens, under reduced motion,
with Save-Data, and when WebGL is missing. Approved so far: the implied-move surface (companies x
sessions x implied move per day) and the opening cut (the step is the realized move, with the three
predictions marked on the cut face). No decorative models.

## 8. Motion
- The reader's hand leads: things move because of scroll, drag, tap or a data change.
- Scroll maps directly to state and is reversible. Never take over scroll speed. No pinned section
  longer than 1.5 viewports.
- Durations: 120-180 ms for press/select, 450-600 ms for chart changes, 700-900 ms for camera moves.
  Ease out with `cubic-bezier(0.23, 1, 0.32, 1)`. Animate transform and opacity only.
- No entrance animation on page load, no staggered fade-ups, no looping or pulsing indicators.
- `prefers-reduced-motion`: movement becomes a cross-fade of at most 150 ms.

## 9. Words
- Plain sentences from the reader's side. Lead with the conclusion, then the evidence.
- Say what is uncertain plainly (sample size, provisional scoring, a null result).
- One date format everywhere: a day is "Thu, Nov 12"; a moment is "Nov 12, 01:42 UTC"; an age is
  "4 minutes old" / "2 days old"; sessions are "before open" / "after close". No ISO dates on screen.
  A day outside the current calendar year always carries its year ("Thu, Aug 14, 2025"); a list that
  spans years is grouped by year instead of repeating it.
- A market day is a "trading day" everywhere: in sentences, titles, notes, table heads and axis captions
  ("Trading days", "9 of 27 trading days", "the first trading day after it"). A "session" is only the part
  of a day a company reports in, "before open" or "after close". The word "sessions" does not appear on screen.
- Things that belong together never break apart: a number and its unit or noun ("20 px", "4.2 times",
  "19 reports", "92.6%" with no space), a time and its zone, compound words ("quota\u2011free", "Nasdaq\u2011100"). Use non-breaking
  spaces and hyphens. No caption or subtitle ends on a single stranded word.
- Say a thing once. An empty or error state has one sentence and, where there is somewhere to go, real
  links.
- No marketing words, no exclamation marks, no emoji, no arrows on links.

## 10. Banned (the usual tells of a generated interface)
Eyebrow labels and tracked caps; KPI-tile walls; identical rounded cards in a grid; icon tiles above
headings; coloured left borders on cards; gradient text; purple/blue gradients; glass; glow; pulsing
"live" dots; mono type as decoration; middle-dot meta strings longer than two items; `transition: all`;
bounce easing; centred everything; placeholder or invented numbers.

## 11. Definition of done for a screen
Screenshots at 320, 360, 390, 768, 1024, 1440 and 1920 px in both themes show no overflow, no clipped text
and no orphaned headings; axe reports no violations; `npm run a11y` passes (one h1, heading order, skip link, a visible focus ring and a 44px
target on every control, reduced motion respected); `npm run cls` reports no run over a layout shift of 0.02; first-load JavaScript is under
180 kB gzip on every route (`npm run test:dist`); keyboard order is sensible; every figure matches the API value it came from; the code and the design have each
been reviewed.
