import { NBSP, formatDay, formatDayIn, formatFixed, nbsp } from "../lib/format";
import { beatsBaseline, type BaselineRow } from "./baseline";
import { toPoints } from "./geometry";
import { MODELS, MODEL_KEYS, RANKING_MINIMUM, type CommonScore, type LiveReport, type ModelKey, type RunningPoint } from "./types";

// The title of each chart is its finding, computed from the data by one pure function here (docs/v1/CHARTS.md). Every
// branch, the "too few to say" ones included, has a unit test.

const plain = (key: string): string => (key in MODELS ? MODELS[key as ModelKey].plain : key);

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function join(names: readonly string[]): string {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

const LEVEL = 1e-9;

/** The keys with the smallest miss, ties included. Entries without a number are left out. */
export function leaders(mae: Readonly<Record<string, number | null | undefined>>, keys: readonly string[] = MODEL_KEYS): string[] {
  const known = keys.flatMap((k) => {
    const v = mae[k];
    return typeof v === "number" ? [{ k, v }] : [];
  });
  if (known.length === 0) return [];
  const best = Math.min(...known.map((e) => e.v));
  return known.filter((e) => e.v - best <= LEVEL).map((e) => e.k);
}

/** A report that has an outcome. */
export function isScored(r: LiveReport): boolean {
  return r.status === "scored" && r.realized !== null;
}

/** A scored report that can be compared with the options market: it has an outcome and an implied move. */
export function isComparable(r: LiveReport): boolean {
  return isScored(r) && r.implied !== null;
}

const reportsWord = (n: number): string => (n === 1 ? "report" : "reports");

/**
 * Chart 1. The counts always agree with the rows drawn: n is the scored reports that have an options estimate, and the
 * title says so when some scored reports do not.
 */
export function ledgerFinding(reports: readonly LiveReport[]): string {
  const scored = reports.filter(isScored);
  if (scored.length === 0) {
    const m = reports.length;
    return `${m === 1 ? "1 prediction is" : `${m} predictions are`} locked. None has been scored yet.`;
  }
  const comparable = scored.filter(isComparable);
  if (comparable.length === 0) {
    return `${scored.length === 1 ? "1 report is" : `${scored.length} reports are`} scored. None has an options estimate to compare.`;
  }
  const more = comparable.filter((r) => (r.realized ?? 0) > (r.implied ?? 0)).length;
  const n = comparable.length;
  const all = n === scored.length;
  const of = all ? `${n} scored ${reportsWord(n)}` : `the ${n} scored ${reportsWord(n)} with an options estimate`;
  return `In ${more} of ${of} the stock moved more than options had priced.`;
}

/** Chart 2. Nothing is ranked under {@link RANKING_MINIMUM} common reports. */
export function scoreboardFinding(common: Pick<CommonScore, "n" | "mae">): string {
  const n = common.n;
  if (n === 0) return "No report has been called by all three yet.";
  const names = leaders(common.mae).map(plain);
  if (names.length === 0) return `No scores are available for the ${n} reports all three called.`;
  const lead = join(names);
  if (n < RANKING_MINIMUM) {
    return `Too early to rank: on the ${n === 1 ? "one" : n} ${reportsWord(n)} all three called, ${lead} ${names.length > 1 ? "are level and closest" : "is closest"}.`;
  }
  return names.length > 1
    ? `On the ${n} reports all three called, ${lead} are level for the smallest average miss.`
    : `On the ${n} reports all three called, ${lead} has the smallest average miss.`;
}

const NOT_YET = "Scores begin after the first reports are in.";

/**
 * Chart 3. Under {@link RANKING_MINIMUM} common reports nothing is ranked, and the title says what the lines show without
 * ranking anyone and without repeating the scoreboard's sentence: how far apart the three averages are. (The in-plot label
 * already says "Too few to rank".) From then on: who has led, and since when.
 */
export function runningFinding(points: readonly RunningPoint[]): string {
  const days = [...points].filter((p) => leaders(p.mae).length > 0).sort((a, b) => a.reaction_day.localeCompare(b.reaction_day));
  const last = days[days.length - 1];
  if (!last) return NOT_YET;
  const lead = days.map((p) => leaders(p.mae));
  const now = lead[lead.length - 1] ?? [];
  if (last.n < RANKING_MINIMUM) {
    const values = MODEL_KEYS.flatMap((k) => (typeof last.mae[k] === "number" ? [toPoints(last.mae[k])] : []));
    const after = `After ${last.n} ${reportsWord(last.n)}`;
    if (values.length < 2) return `${after} only ${join(MODEL_KEYS.filter((k) => typeof last.mae[k] === "number").map(plain))} has an average miss.`;
    return `${after} the ${values.length === 3 ? "three" : values.length} averages are within ${formatFixed(Math.max(...values) - Math.min(...values), 2)} points of each other.`;
  }
  const before = lead[lead.length - 2] ?? [];
  const day = formatDay(last.reaction_day);
  if (now.length > 1) return `${capitalize(join(now.map(plain)))} are level on ${day}.`;
  const [who] = now;
  const same = (a: readonly string[]) => a.length === 1 && a[0] === who;
  if (days.length > 1 && !same(before)) return `${capitalize(plain(who ?? ""))} moved ahead on ${day}.`;
  let from = lead.length - 1;
  while (from > 0 && same(lead[from - 1] ?? [])) from -= 1;
  return `${capitalize(plain(who ?? ""))} has had the smallest average miss since ${formatDay(days[from]?.reaction_day)}.`;
}

/**
 * Decimals for a p-value: two, three below 0.01 (so 0.004 is not "0.00"), and more just under 0.05 (so a winner at 0.049 or
 * 0.0496 is never shown as 0.05 or 0.050, which are not below the line).
 */
function pDecimals(p: number): number {
  if (p < 0.01) return 3;
  if (p >= 0.05) return 2;
  // Under 0.05 the figure must stay under 0.05: as many decimals as it takes (0.049 needs three, 0.0496 four, 0.04999 five).
  for (let d = 2; d < 6; d += 1) if (Math.round(p * 10 ** d) / 10 ** d < 0.05) return d;
  return 6;
}

/**
 * A p-value as a reader should see it: two decimals, three below 0.01 (so 0.004 is not "0.00"), "< 0.001" below that.
 * Non-breaking spaces, so "p = 0.43" never splits across lines.
 */
export function formatP(p: number | null): string {
  if (p === null) return "p not available";
  if (p < 0.001) return "p\u00A0<\u00A00.001";
  return `p\u00A0=\u00A0${formatFixed(p, pDecimals(p))}`;
}

/** A difference in percentage points, two decimals: "0.03 points". */
export function formatPoints(value: number): string {
  // A difference that two decimals would show as 0.00 is "less than 0.01 points", never "0.00 points better".
  if (Math.abs(value) < 0.005) return "less than\u00A00.01\u00A0points";
  return `${formatFixed(Math.abs(value), 2)}\u00A0points`;
}

/** The figure of a p-value without its "p =": "0.43", "0.007", "<\u00A00.001" (the same rules as {@link formatP}). */
export function pNumber(p: number): string {
  if (p < 0.001) return "<\u00A00.001";
  return formatFixed(p, pDecimals(p));
}

/**
 * Chart 7. Did any model beat the baseline on validation? In the axis's unit (points), never a relative percentage; the
 * relative figure belongs in the subtitle.
 */
export function baselineFinding(rows: readonly BaselineRow[]): string {
  const closest = [...rows].sort((a, b) => a.diff - b.diff)[0];
  if (!closest) return "No model has been validated against the baseline yet.";
  const winners = rows.filter(beatsBaseline);
  if (winners.length > 0) {
    const names = capitalize(join(winners.map((r) => r.words)));
    return winners.length === 1
      ? `${names} beats the baseline on validation: its 95% interval lies left of zero and the adjusted test agrees.`
      : `${names} beat the baseline on validation: their 95% intervals lie left of zero and the adjusted test agrees.`;
  }
  const how = `is ${formatPoints(closest.diff)} ${closest.diff < 0 ? "better" : "worse"}`;
  return `No model beats the baseline on validation. The closest, ${closest.words}, ${how} (${formatP(closest.p)}).`;
}

// ---- Part B: gap path, event field, technology split, implied-move heatmap, implied history, the break.

const percent = (v: number, decimals = 1): string => `${formatFixed(v, decimals)}%`;

/** The reports under which a typical move is not stated: below this many, the title says it is too few. */
export const EVENT_MINIMUM = 30;

/** Chart 5. The median and the 90th percentile of every report shown, or "too few to say". */
export function eventFinding(stats: { n: number; median: number | null; p90: number | null }): string {
  if (stats.n === 0 || stats.median === null || stats.p90 === null) return "There are no earnings reports to show.";
  if (stats.n < EVENT_MINIMUM) return `Only ${stats.n} ${reportsWord(stats.n)}: too few to say what a typical move is.`;
  return `A typical earnings‑day move is ${percent(stats.median)}. One report in ten moves more than ${percent(stats.p90)}.`;
}

/** Chart 6. Where the two groups' medians sit, or why they cannot be compared. */
export function techFinding(tech: { n: number; median: number | null }, non: { n: number; median: number | null }): string {
  if (tech.median === null || non.median === null) return `There are no ${tech.median === null ? "technology" : "non‑technology"} reports to compare.`;
  if (tech.n < EVENT_MINIMUM || non.n < EVENT_MINIMUM) return `Too few reports in one group to compare: ${tech.n} technology, ${non.n} non‑technology.`;
  const a = percent(tech.median);
  const b = percent(non.median);
  if (a === b) return `Technology and non‑technology names both move ${a} at the median.`;
  return `Technology names move ${a} at the median, non‑technology ${b}.`;
}

/**
 * What the heatmap's title counts: the companies that have reported and have a value both at their last close before the report and
 * on the first session after it (`n`), how many of them had the bigger move at the last close before (`higher`), and the median of
 * before over after across those same companies (`ratio`).
 */
export type HeatStat = { n: number; higher: number; ratio: number | null };

/**
 * Chart 8, in plain words and saying exactly what was compared: the daily move options priced at the last close before the report
 * against the first session after it, for how many of the companies that have reported, and typically how many times as big.
 */
export function heatmapFinding(s: HeatStat): string {
  const compared = "options priced a bigger daily move at the last close before the report than on the first trading day after it";
  const times = s.ratio === null ? "" : `, typically ${formatFixed(s.ratio, 1)} times as big`;
  if (s.n === 0) return "No company in the grid has reported yet.";
  if (s.n === 1) return s.higher === 1 ? `For the one company that has reported, ${compared}${times}.` : "For the one company that has reported, options did not price a bigger daily move at the last close before the report than on the first trading day after it.";
  if (s.higher === s.n) return `For all ${s.n} companies that have reported, ${compared}${times}.`;
  if (s.higher === 0) return `For none of the ${s.n} companies that have reported did options price a bigger daily move at the last close before the report than on the first trading day after it.`;
  return `For ${s.higher} of the ${s.n} companies that have reported, ${compared}${times}.`;
}

/** What the implied history's title states. */
export type ImpliedStat =
  | { kind: "after"; peak: number; after: number; sessionsBefore: number }
  | { kind: "before"; now: number; nowDay: string; then: number | null; thenDay: string | null }
  | { kind: "range"; min: number; max: number; n: number }
  | { kind: "none" };

/** Chart 9. Percent a day. `year` is the current year: a day in another year carries its year (DESIGN.md section 9). */
export function impliedFinding(s: ImpliedStat, year?: number): string {
  const day = (d: string): string => (year === undefined ? formatDay(d) : formatDayIn(d, year));
  if (s.kind === "none") return "Options prices are not available for this company yet.";
  // One session before the report is not a peak, only what options priced then.
  if (s.kind === "after") return `Options priced ${s.sessionsBefore === 1 ? "" : "a peak of "}${percent(s.peak)} a day before the report and ${percent(s.after)} a day after it.`;
  if (s.kind === "before") {
    const now = percent(s.now);
    // The history is of snapshots, the last of which may be days old: the sentence says which, and is in the past tense.
    const at = `at the last snapshot, ${day(s.nowDay)},`;
    if (s.then === null || s.thenDay === null) return nbsp(`Options priced ${now} a day ${at.replace(/,$/, "")}.`);
    const then = percent(s.then);
    if (now === then) return nbsp(`Options priced ${now} a day ${at} the same as on ${day(s.thenDay)}.`);
    return nbsp(`Options priced ${now} a day ${at} ${s.now > s.then ? "up" : "down"} from ${then} on ${day(s.thenDay)}.`);
  }
  const [lo, hi] = [percent(s.min), percent(s.max)];
  if (s.n === 1) return `Options priced ${lo} a day on the one trading day so far.`;
  return lo === hi ? `Options priced ${lo} a day on each of the ${s.n} trading days.` : `Options priced between ${lo} and ${hi} a day over ${s.n} trading days.`;
}

/** Chart 4, one report: how far the stock moved on its earnings day, in typical days. `times` is null when the typical day is not known. */
export function gapFinding(company: string, day: string, move: number | null, times: number | null, year?: number): string {
  if (move === null) return `${company} has not closed on its reaction day yet.`;
  const verb = Math.abs(move) < 0.05 ? "was unchanged" : move > 0 ? `rose ${percent(move)}` : `fell ${percent(Math.abs(move))}`;
  const head = `${company} ${verb} on ${year === undefined ? formatDay(day) : formatDayIn(day, year)}`;
  if (times === null) return nbsp(`${head}.`);
  if (times < 0.05) return nbsp(`${head}, far less than a typical day.`);
  if (times >= 0.95 && times < 1.05) return nbsp(`${head}, about a typical day.`);
  return nbsp(`${head}, ${formatFixed(times, 1)} times its typical day.`);
}

const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** A name's possessive: "Apple’s", "Cisco Systems’". */
const possessive = (name: string): string => (name.endsWith("s") ? `${name}’` : `${name}’s`);

/**
 * Chart 4, small multiples: the size of the moves of a company's last reports (absolute, in percent). `drawn` is how many panels the
 * chart shows; the title counts those, and says so when a report has no close for its reaction day yet and so no move to state.
 */
export function gapsFinding(company: string, sizes: readonly number[], drawn: number = sizes.length): string {
  const sortedSizes = [...sizes].sort((a, b) => a - b);
  const n = sortedSizes.length;
  if (n === 0) return `${company} has no earnings\u2011day moves to show yet.`;
  const mid = n % 2 === 1 ? (sortedSizes[(n - 1) / 2] ?? 0) : ((sortedSizes[n / 2 - 1] ?? 0) + (sortedSizes[n / 2] ?? 0)) / 2;
  const lo = sortedSizes[0] ?? 0;
  const hi = sortedSizes[n - 1] ?? 0;
  const of = drawn > n ? `${possessive(company)} last ${NUMBER_WORDS[drawn] ?? String(drawn)} reports on file: ${n === 1 ? "the one that has a close for its reaction day" : `the ${NUMBER_WORDS[n] ?? String(n)} that have a close for their reaction day`}` : null;
  if (n === 1) return of ? `${of} moved it by ${percent(lo)}.` : `${possessive(company)} last report on file moved it by ${percent(lo)}.`;
  const word = NUMBER_WORDS[n] ?? String(n);
  return of ? `${of} moved it by ${percent(mid)} at the median, from ${percent(lo)} to ${percent(hi)}.` : `${possessive(company)} last ${word} reports on file moved it by ${percent(mid)} at the median, from ${percent(lo)} to ${percent(hi)}.`;
}

/** What the break's title states about the report on show. `move` is the signed move in percent from the price path. */
export type BreakStat = { company: string; move: number | null; confirmed: boolean; implied: number | null; b0: number | null; v0: number | null };

/**
 * Chart 10, the caption: one report as an example, in plain words. "The latest of 19 scored reports: Applied Materials fell 2.7% on its
 * earnings day. Options had priced ±7.4%, its own history ±6.5% and the model ±8.0%." Another report is "Report 3 of 19: ...". A source
 * that made no prediction is left out of the sizes and named. `index` is the report's place, oldest first, among `total`.
 */
export function breakFinding(s: BreakStat, index = 0, total = 1): string {
  const head = total <= 1 ? "The only scored report so far" : index === total - 1 ? `The latest of ${total}${NBSP}scored${NBSP}reports` : `Report ${index + 1} of ${total}`;
  const when = s.confirmed ? "its earnings day" : "what the calendar says was its earnings day";
  const did = s.move === null ? `${s.company} has no close for ${when} yet` : Math.abs(s.move) < 0.05 ? `${s.company} closed unchanged on ${when}` : `${s.company} ${s.move > 0 ? "rose" : "fell"} ${percent(Math.abs(s.move))} on ${when}`;
  const size = (v: number): string => `±${percent(v)}`;
  const said: string[] = [];
  const left: string[] = [];
  if (s.implied !== null) said.push(`options had priced ${size(s.implied)}`);
  else left.push("options made no estimate");
  if (s.b0 !== null) said.push(`its own history ${size(s.b0)}`);
  else left.push("its own history made no prediction");
  if (s.v0 !== null) said.push(`the model ${size(s.v0)}`);
  else left.push("the model made no prediction");
  // The first source named carries the verb ("had priced", or "had said" when options made no estimate).
  if (s.implied === null && said[0]) said[0] = said[0].replace(/^(its own history|the model)/, "$1 had said");
  const sentences = [`${head}: ${did}.`];
  if (said.length > 0) sentences.push(`${capitalize(join(said))}.`);
  if (left.length > 0) sentences.push(`${capitalize(join(left))}.`);
  return nbsp(sentences.join(" "));
}
