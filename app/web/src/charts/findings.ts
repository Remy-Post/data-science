import { formatDay, formatFixed } from "../lib/format";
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
