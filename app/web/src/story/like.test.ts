import { describe, expect, it } from "vitest";
import { heatmapFinding } from "../charts/findings";
import { heatStat } from "../charts/heatmap";
import { nbsp } from "../lib/format";
import { STORY } from "./fixtures";
import { LIKE } from "./like";
import { bigMoveShare, dataLede, heldUpLede, liveProgress, modelYears, questionLede, splitLede } from "./sentences";
import { verdict } from "./verdict";

// A sentence's skeleton is the sentence: the same words and the same non-breaking spaces, so the bar wraps onto the same lines. The page
// binds a number to its noun in every finding (nbsp), so the sentence is compared as the page sets it.
describe("the bars that stand in for the story's sentences", () => {
  const { live, meta, validation, events, surface } = STORY;
  it("are the sentences the real payloads give", () => {
    expect(LIKE.verdict).toBe(nbsp(verdict(live)));
    expect(LIKE.question).toBe(nbsp(questionLede(validation, null, modelYears(events)) ?? ""));
    expect(LIKE.data).toBe(nbsp(dataLede(events) ?? ""));
    expect(LIKE.market).toBe(nbsp(heatmapFinding(heatStat(surface))));
    expect(LIKE.models).toBe(nbsp(splitLede(events) ?? ""));
    expect(LIKE.heldUp).toBe(nbsp(heldUpLede(validation, modelYears(events)) ?? ""));
    expect(LIKE.liveTest).toBe(nbsp(liveProgress(live, meta)));
    expect(bigMoveShare(validation)?.n).toBe(5497);
  });
});
