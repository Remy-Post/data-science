import { FONT, textWidth } from "../lib/textWidth";
import type { LinearScale } from "./geometry";
import { axisLabels, shortDay } from "./running";

/**
 * Labels for a row of sessions: every session ("Nov 4") when each has room (its label's width and 8px), else the first day
 * with data and the Mondays, as the running error does.
 */
export function sessionLabels(sessions: readonly string[], x: LinearScale, firstData: number | null, measure: (t: string) => number = (t) => textWidth(t, FONT.sans(400, 12))): { text: string; x: number }[] {
  if (sessions.length < 2) return sessions.map((s, i) => ({ text: shortDay(s), x: x(i) }));
  const step = Math.abs(x(1) - x(0));
  const widest = Math.max(...sessions.map((s) => measure(shortDay(s))));
  if (step >= widest + 8) return sessions.map((s, i) => ({ text: shortDay(s), x: x(i) }));
  return axisLabels(sessions, x, firstData);
}
