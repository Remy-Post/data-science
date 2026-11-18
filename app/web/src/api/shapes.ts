import { parseCalendarDate } from "../lib/format";

// The nested fields the chart kit reads from the events, surface and company payloads, checked before a chart draws
// them (the same job SHAPES in resources.ts does for live, meta and validation). A payload that has the right top-level
// fields but a malformed row would otherwise throw inside a chart, or draw a wrong picture without saying so.

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isNumOrNull = (v: unknown): v is number | null => v === null || isNum(v);
const isStrOrNull = (v: unknown): v is string | null => v === null || isStr(v);
const isDay = (v: unknown): v is string => parseCalendarDate(v) !== null;
const isDayOrNull = (v: unknown): v is string | null => v === null || isDay(v);
const isIndexOrNull = (v: unknown): v is number | null => v === null || (typeof v === "number" && Number.isInteger(v) && v >= 0);
const isArrayOf = (v: unknown, each: (item: unknown) => boolean): v is unknown[] => Array.isArray(v) && v.every(each);
const oneOf =
  (...allowed: readonly string[]) =>
  (v: unknown): boolean =>
    typeof v === "string" && allowed.includes(v);
const SESSION = oneOf("pre_market", "intraday", "after_close");
const SPLIT = oneOf("train", "val", "test");
const QUALITY = (v: unknown): boolean => v === null || v === "quotes" || v === "theo";

/** `events`: columnar, every array as long as `n`, indices into `tickers`, moves that are finite and not negative. */
export function eventsShape(b: Rec): boolean {
  const n = b["n"];
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return false;
  const tickers = b["tickers"];
  if (!isArrayOf(tickers, isStr)) return false;
  const column = (name: string, each: (v: unknown) => boolean): boolean => {
    const values = b[name];
    return Array.isArray(values) && values.length === n && values.every(each);
  };
  return (
    column("date", isDay) &&
    column("ticker_index", (v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < tickers.length) &&
    column("abs_move", (v) => isNum(v) && v >= 0) &&
    column("tech", (v) => v === 0 || v === 1) &&
    column("split", SPLIT) &&
    column("session", SESSION) &&
    isNum(b["unmeasured"])
  );
}

/** `surface`: the session list and, per company, cells arrays as long as the session list. */
export function surfaceShape(b: Rec): boolean {
  const meta = b["meta"];
  if (!isRec(meta) || !isArrayOf(meta["sessions"], isDay)) return false;
  const sessions = meta["sessions"];
  const cells = (v: unknown, each: (x: unknown) => boolean): boolean => Array.isArray(v) && v.length === sessions.length && v.every(each);
  return (
    isArrayOf(b["tickers"], (t) => {
      if (!isRec(t)) return false;
      return (
        isStr(t["ticker"]) &&
        isStrOrNull(t["company"]) &&
        isNum(t["tech"]) &&
        oneOf("reported", "soon", "rest")(t["group"]) &&
        isIndexOrNull(t["report_session_index"]) &&
        isIndexOrNull(t["reaction_session_index"]) &&
        isIndexOrNull(t["last_pre_session_index"]) &&
        isDayOrNull(t["report_date"]) &&
        (t["session"] === null || SESSION(t["session"])) &&
        isDayOrNull(t["reaction_day"]) &&
        cells(t["h_norm"], isNumOrNull) &&
        cells(t["h_raw"], isNumOrNull) &&
        cells(t["dte"], isNumOrNull) &&
        cells(t["quality"], QUALITY) &&
        cells(t["null_reason"], isStrOrNull)
      );
    })
  );
}

/** The implied history of a company (the same cells as one surface row). */
export function impliedHistoryShape(h: unknown): boolean {
  if (h === null) return true;
  if (!isRec(h) || !isArrayOf(h["sessions"], isDay)) return false;
  const n = h["sessions"].length;
  const cells = (v: unknown, each: (x: unknown) => boolean): boolean => Array.isArray(v) && v.length === n && v.every(each);
  return cells(h["h_norm"], isNumOrNull) && cells(h["h_raw"], isNumOrNull) && cells(h["dte"], isNumOrNull) && cells(h["quality"], QUALITY) && cells(h["null_reason"], isStrOrNull);
}

/** `companies/{ticker}`: the price paths, the past events, the company's live and upcoming reports, the implied history. */
export function companyShape(b: Rec): boolean {
  const paths = b["price_paths"];
  if (!isRec(paths) || !isArrayOf(paths["days"], (d) => typeof d === "number" && Number.isInteger(d))) return false;
  const days = paths["days"];
  return (
    isStr(b["ticker"]) &&
    isStr(b["company"]) &&
    isArrayOf(paths["paths"], (p) => isRec(p) && isDay(p["report_date"]) && isDay(p["reaction_day"]) && SESSION(p["session"]) && isNumOrNull(p["sigma20"]) && Array.isArray(p["closes"]) && p["closes"].length === days.length && p["closes"].every(isNumOrNull)) &&
    isArrayOf(b["events"], (e) => isRec(e) && isDay(e["report_date"]) && isDay(e["reaction_day"]) && isNum(e["move"]) && isNum(e["abs_move"]) && isNumOrNull(e["sigma20"]) && SPLIT(e["split"])) &&
    isArrayOf(b["live"], (r) => isRec(r) && isDay(r["report_date"]) && SESSION(r["session"]) && isDay(r["reaction_day"])) &&
    isArrayOf(b["upcoming"], (u) => isRec(u) && isDay(u["report_date"]) && SESSION(u["session"]) && isDay(u["reaction_day_expected"])) &&
    impliedHistoryShape(b["implied_history"])
  );
}
