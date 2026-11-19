import { FONT, textWidth } from "../lib/textWidth";
import type { LinearScale } from "./geometry";
import { axisLabels, shortDay } from "./running";

/**
 * Labels for a row of sessions: every session ("Nov 4") when each has room (its label's width and 8px), else every session as a
 * day number with the month on the first and where it changes ("Nov 4", "5", "6", "9"), else the first day with data and the
 * Mondays, as the running error does.
 */
export function sessionLabels(sessions: readonly string[], x: LinearScale, firstData: number | null, measure: (t: string) => number = (t) => textWidth(t, FONT.sans(400, 12))): { text: string; x: number }[] {
  if (sessions.length < 2) return sessions.map((s, i) => ({ text: shortDay(s), x: x(i) }));
  const step = Math.abs(x(1) - x(0));
  const widest = Math.max(...sessions.map((s) => measure(shortDay(s))));
  if (step >= widest + 8) return sessions.map((s, i) => ({ text: shortDay(s), x: x(i) }));
  // Too narrow for "Nov 4": the day numbers, with the month on the first and where the month changes.
  const compact = sessions.map((s, i) => ({ text: i === 0 || s.slice(5, 7) !== (sessions[i - 1] ?? "").slice(5, 7) ? shortDay(s) : String(Number(s.slice(8, 10))), x: x(i) }));
  const widths = compact.map((c) => measure(c.text));
  if (widths.every((w, i) => i === 0 || step >= (w + (widths[i - 1] ?? 0)) / 2 + 6)) return compact;
  return axisLabels(sessions, x, firstData);
}
