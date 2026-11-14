import { describe, expect, it } from "vitest";
import { LEDGER_ROWS, axisMax, ledgerFinding } from "./ledger";

describe("ledger sample", () => {
  it("states the finding it computed from the rows", () => {
    // NBIS 16.8 > 13.2 and CRWV 24.7 > 18.1; AMAT 2.7 < 7.4 and CSCO 1.2 < 8.9.
    expect(ledgerFinding(LEDGER_ROWS)).toBe("In 2 of these 4 reports the stock moved more than options had priced.");
  });
  it("counts only strictly larger realized moves", () => {
    expect(ledgerFinding([{ ticker: "X", date: "2026-11-12", session: "after close", b0: 1, v0: 1, options: 5, realized: 5 }])).toBe(
      "In 0 of these 1 reports the stock moved more than options had priced.",
    );
  });
  it("starts the axis at zero and rounds the top up to ten", () => {
    expect(axisMax(LEDGER_ROWS)).toBe(30);
  });
});
