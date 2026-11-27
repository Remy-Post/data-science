import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast";

describe("contrastRatio", () => {
  it("is 21 for black on white and 1 for a colour on itself", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrastRatio("#F8FAFD", "#F8FAFD")).toBeCloseTo(1, 5);
  });
  it("does not depend on the order", () => {
    expect(contrastRatio("#0F192C", "#F8FAFD")).toBeCloseTo(contrastRatio("#F8FAFD", "#0F192C"), 8);
  });
  it("matches the ratios published in the design book", () => {
    // design/book/index.html: Porcelain ink 16.8:1, ink 3 4.9:1; Vault ink 16.9:1.
    expect(contrastRatio("#0F192C", "#F8FAFD")).toBeCloseTo(16.8, 1);
    expect(contrastRatio("#646E7F", "#F8FAFD")).toBeCloseTo(4.9, 1);
    expect(contrastRatio("#EDF0F6", "#070E1B")).toBeCloseTo(16.9, 1);
  });
  it("rejects a malformed colour", () => {
    expect(() => contrastRatio("red", "#FFFFFF")).toThrow(RangeError);
  });
});
