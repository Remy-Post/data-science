import { NBSP } from "../lib/format";

/**
 * A sentence of the usual length for each computed sentence, set in the bar that stands in for it while its payload loads (TextSkeleton).
 * It is the sentence the real payloads give, word for word and with the same non-breaking spaces, so the bar wraps onto the same lines as
 * the sentence will and nothing below it moves when it arrives. like.test.ts holds each one to the real sentence.
 */
const n = (text: string): string => text.replaceAll("~", NBSP);

export const LIKE = {
  verdict: n("Too early to call. After 15~reports all three predicted, each stock’s own history (B0) is closest: 3.44~points off on average, against 3.78 for the model (v0) and 3.91 for options."),
  question: n("Of the 5,497 reports from 2004~to~2023 with enough history to model, 51.9% moved the stock by more than twice its typical day."),
  data: n("The history holds 7,018~earnings reports from 101~companies, 2004~to~2026."),
  market: n("Across the 19~scored reports with an options estimate, options priced an average move of 10.6% and the stocks moved an average of 11.6%."),
  models: n("Both predictors were frozen on Wed,~Nov~4, the day the live test began."),
  heldUp: n("On the validation years, no model beat a stock’s own history. Across 2004~to~2023, technology stocks moved more than the rest."),
  liveTest: n("19~predictions are locked and 19~of them are scored, 10~of~27 trading~days into the test."),
} as const;
