import { NBSP, nbsp } from "../lib/format";

/**
 * A sentence of the usual length for each computed sentence, set in the bar that stands in for it while its payload loads (TextSkeleton).
 * It is the sentence the real payloads give, word for word and with the same non-breaking spaces, so the bar wraps onto the same lines as
 * the sentence will and nothing below it moves when it arrives. like.test.ts holds each one to the real sentence.
 */
const n = (text: string): string => nbsp(text.replaceAll("~", NBSP));

export const LIKE = {
  verdict: n("Too early to call. After 15~reports, each stock’s own history has missed by the least: 3.44~percentage~points on average, against 3.78 for the model and 3.91 for the options market."),
  question: n("Of the 5,497 reports from 2004~to~2023 with enough history to model, 51.9% moved the stock by more than twice its typical day."),
  data: n("The history holds 7,018~earnings reports from 101~companies, 2004~to~2026."),
  market: n("For all 19 companies that have reported, options priced a bigger daily move at the last close before the report than on the first trading day after it, typically 1.8 times as big."),
  models: n("Models learn from the years to 2021 and are compared on 2022~and~2023; the years from 2024 stay sealed for that comparison."),
  heldUp: n("On the validation years, no model beat a stock’s own history. Across 2004~to~2023, technology stocks moved more than the rest."),
  liveTest: n("19~predictions are locked and 19~of them are scored, 10~of~27 trading~days into the test."),
} as const;
