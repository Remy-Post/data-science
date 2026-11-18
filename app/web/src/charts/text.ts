import { MINUS, NBSP, formatFixed } from "../lib/format";

// Small wording helpers shared by the findings and the labels.

/** A size in points with a sign: "+6.2" and "−6.2" (the true minus). */
export function signed(value: number, decimals = 1): string {
  const text = formatFixed(value, decimals);
  return text.startsWith(MINUS) || Number(text.replaceAll(",", "")) === 0 ? text : `+${text}`;
}

/** A percent move with a sign, its sign and number bound to the percent sign: "−6.2%". */
export function signedPercent(value: number, decimals = 1): string {
  return `${signed(value, decimals)}%`;
}

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"] as const;
/** A count in words up to ten ("eight"), digits beyond. */
export function countWord(n: number): string {
  return WORDS[n] ?? String(n);
}

/** "1 report" / "2 reports". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n}${NBSP}${n === 1 ? one : many}`;
}
