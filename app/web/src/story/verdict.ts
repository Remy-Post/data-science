import { isScored, leaders } from "../charts/findings";
import { MODEL_KEYS, RANKING_MINIMUM, type LivePayload, type ModelKey } from "../charts/types";
import { NBSP, asOfPrefix, formatCount, formatFixed } from "../lib/format";

// The opening's verdict, on its own because it is the one sentence the page needs before anything else has loaded.

/** A fraction of price as percentage points with two decimals, the way a headline score is written: 0.0344 is "3.44". */
const twoDecimals = (fraction: number): string => formatFixed(fraction * 100, 2);
const count = (n: number, one: string, many = `${one}s`): string => `${formatCount(n)}${NBSP}${n === 1 ? one : many}`;

/** How the verdict names each source, in plain words: the codes B0 and v0 are introduced in the models chapter, not here. */
const SOURCE_NAME: Record<ModelKey, string> = { B0: "each stock’s own history", v0: "the model", implied: "the options market" };

/** "A and B", "A, B and C". */
export function list(names: readonly string[]): string {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

/**
 * The scoreboard's finding as the verdict so far (the lede under the page's title): who has missed by the least on the reports all
 * three sources predicted, by how much, and whether that is enough to say. Under {@link RANKING_MINIMUM} such reports it says "Too
 * early to call" before anything else. With nothing scored, it says there is no verdict.
 */
export function verdict(live: Pick<LivePayload, "reports" | "scoreboard">): string {
  const locked = live.reports.length;
  const scored = live.reports.filter(isScored).length;
  const { common } = live.scoreboard;
  if (locked === 0) return "No verdict yet: no prediction is locked. Scores begin once the first reports are in.";
  if (scored === 0) return "No verdict yet: no report has been scored. Each prediction is locked before its report, and scores begin once the first reports are in.";
  const best = leaders(common.mae) as ModelKey[];
  if (common.n === 0 || best.length === 0) {
    return `No verdict yet: ${count(scored, "report is", "reports are")} scored, but ${scored === 1 ? "it was" : "none was"} predicted by all three sources, so there is nothing to compare.`;
  }
  const early = common.n < RANKING_MINIMUM;
  const lead = list(best.map((k) => SOURCE_NAME[k]));
  const top = common.mae[best[0] ?? "B0"] ?? 0;
  const others = MODEL_KEYS.filter((k) => !best.includes(k) && typeof common.mae[k] === "number");
  const against = others.length === 0 ? "" : `, against ${list(others.map((k) => `${twoDecimals(common.mae[k] ?? 0)} for ${SOURCE_NAME[k]}`))}`;
  const head = `${early ? "Too early to call. After" : "After"} ${count(common.n, "report")}`;
  const missed = best.length === 3 ? `${lead} are level` : best.length === 2 ? `${lead} are level, with the smallest miss` : `${lead} has missed by the least`;
  return `${head}, ${missed}: ${twoDecimals(top)}${NBSP}percentage${NBSP}points on average${against}.`;
}

/**
 * The verdict, dated when the figures are not live: an offline copy, or live data kept after the API stopped answering, starts with
 * "As of Sat, Nov 14: " (the day the copy was built), so a verdict that may be days old never reads as today's.
 */
export function ledeFor(source: "live" | "offline" | "last-live", generatedAt: string | null, live: Pick<LivePayload, "reports" | "scoreboard">): string {
  return asOfPrefix(source, generatedAt) + verdict(live);
}

