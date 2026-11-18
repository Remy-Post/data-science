import { NBSP } from "../lib/format";

/**
 * A sentence of the usual length for each computed sentence, set in the bar that stands in for it while its payload loads (TextSkeleton).
 * It is the sentence the real payloads give, word for word and with the same non-breaking spaces, so the bar wraps onto the same lines as
 * the sentence will and nothing below it moves when it arrives. like.test.ts holds each one to the real sentence.
 */
const n = (text: string): string => text.replaceAll("~", NBSP);

export const LIKE = {
  verdict: n("Too early to call: after 15~reports that all three predicted, each stock’s own history (B0) is closest, missing by 3.44~points on average, against 3.78 for the model (v0) and 3.91 for the options market."),
  question: "In the 5,497 reports that train and check the models, 51.9% moved the stock by more than twice its typical day.",
  data: n("The history holds 7,018~earnings reports from 101~companies, 2004~to~2026."),
  market: n("Across the 19~scored reports with an options estimate, options priced an average move of 10.6% and the stocks moved an average of 11.6%."),
  models: n("Both predictors were frozen on Wed,~Nov~4, the day the live test began."),
  heldUp: "On the validation years, no model beat a stock’s own history, and technology stocks do move more than the rest.",
  liveTest: n("19~predictions are locked and 19~of them are scored, 10~of~27 trading~days into the test."),
} as const;
