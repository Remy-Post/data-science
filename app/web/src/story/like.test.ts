import { describe, expect, it } from "vitest";
import { STORY } from "./fixtures";
import { LIKE } from "./like";
import { bigMoveShare, dataLede, heldUpLede, liveProgress, marketLede, modelYears, modelsLede, questionLede } from "./sentences";
import { verdict } from "./verdict";

// A sentence's skeleton is the sentence: the same words and the same non-breaking spaces, so the bar wraps onto the same lines.
describe("the bars that stand in for the story's sentences", () => {
  const { live, meta, validation, events } = STORY;
  it("are the sentences the real payloads give", () => {
    expect(LIKE.verdict).toBe(verdict(live));
    expect(LIKE.question).toBe(questionLede(validation, null, modelYears(events)));
    expect(LIKE.data).toBe(dataLede(events));
    expect(LIKE.market).toBe(marketLede(live));
    expect(LIKE.models).toBe(modelsLede(meta));
    expect(LIKE.heldUp).toBe(heldUpLede(validation, modelYears(events)));
    expect(LIKE.liveTest).toBe(liveProgress(live, meta));
    expect(bigMoveShare(validation)?.n).toBe(5497);
  });
});
