import { describe, expect, it } from "vitest";
import { estimateWidth, textWidth } from "./textWidth";

describe("textWidth", () => {
  it("estimates from the font size where nothing can measure", () => {
    expect(estimateWidth("abcdefghij", "500 13px Hanken Grotesk")).toBeCloseTo(10 * 13 * 0.55, 8);
    expect(estimateWidth("abcd", "500 13px JetBrains Mono")).toBeCloseTo(4 * 13 * 0.6, 8);
    expect(estimateWidth("abc", "bold")).toBeCloseTo(3 * 13 * 0.55, 8);
  });
  it("is zero for no text and grows with it", () => {
    expect(textWidth("", "13px sans-serif")).toBe(0);
    expect(textWidth("a much longer line", "13px sans-serif")).toBeGreaterThan(textWidth("short", "13px sans-serif"));
  });
});
