import { describe, expect, it } from "vitest";
import { FIXTURES } from "../charts/fixtures";
import eventsJson from "../charts/__fixtures__/events.json";
import surfaceJson from "../charts/__fixtures__/surface.json";
import csco from "../charts/__fixtures__/companies/CSCO.json";
import { formatDayYear } from "../lib/format";
import { plainCompanyName } from "../lib/companyName";
import { isPayload } from "./resources";

const clone = <T>(v: T): T => structuredClone(v);
type Path = (string | number)[];
function edit(root: unknown, path: Path, value: unknown): void {
  let at = root as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  at[path[path.length - 1]!] = value;
}

describe("the real payloads and every edge-case fixture pass the guards", () => {
  it("events, surface and company payloads", () => {
    expect(isPayload("events", eventsJson)).toBe(true);
    expect(isPayload("surface", surfaceJson)).toBe(true);
    expect(isPayload("companies/CSCO", csco)).toBe(true);
    expect(Object.keys(FIXTURES.eventsEdge)).toHaveLength(5);
  });
});

describe("events", () => {
  const broken: [string, Path, unknown][] = [
    ["a count that is not a whole number", ["n"], 1.5],
    ["a column shorter than the count", ["abs_move"], [0.01]],
    ["a date that is not a calendar date", ["date", 0], "2020-02-30"],
    ["a ticker index outside the list", ["ticker_index", 0], 999],
    ["a negative move", ["abs_move", 0], -0.01],
    ["a move that is not a number", ["abs_move", 0], "0.01"],
    ["a technology flag that is not 0 or 1", ["tech", 0], 2],
    ["a split that does not exist", ["split", 0], "holdout"],
    ["a session that does not exist", ["session", 0], "lunch"],
    ["tickers that are not names", ["tickers"], [1, 2]],
    ["a missing count of unmeasured events", ["unmeasured"], null],
  ];
  it.each(broken)("refuses %s", (_n, path, value) => {
    const body = clone(eventsJson);
    edit(body, path, value);
    expect(isPayload("events", body)).toBe(false);
  });
  it("accepts no reports at all", () => {
    expect(isPayload("events", FIXTURES.eventsEdge["No reports"])).toBe(true);
  });
});

describe("surface", () => {
  const broken: [string, Path, unknown][] = [
    ["a session list that is not dates", ["meta", "sessions", 0], "Nov 4"],
    ["a company without a group", ["tickers", 0, "group"], "maybe"],
    ["cells fewer than the sessions", ["tickers", 0, "h_norm"], [0.01]],
    ["a cell that is a string", ["tickers", 0, "h_norm", 0], "0.01"],
    ["a quality that does not exist", ["tickers", 0, "quality", 0], "guess"],
    ["a report index that is negative", ["tickers", 0, "report_session_index"], -1],
    ["a report date that is not a date", ["tickers", 0, "report_date"], "soon"],
    ["a company that is not an object", ["tickers", 0], null],
  ];
  it.each(broken)("refuses %s", (_n, path, value) => {
    const body = clone(surfaceJson);
    edit(body, path, value);
    expect(isPayload("surface", body)).toBe(false);
  });
});

describe("company", () => {
  const broken: [string, Path, unknown][] = [
    ["a path of the wrong length", ["price_paths", "paths", 0, "closes"], [100]],
    ["a close that is a string", ["price_paths", "paths", 0, "closes", 0], "100"],
    ["days that are not whole numbers", ["price_paths", "days", 0], 0.5],
    ["a path whose reaction day is not a date", ["price_paths", "paths", 0, "reaction_day"], "later"],
    ["a typical day that is a string", ["price_paths", "paths", 0, "sigma20"], "0.01"],
    ["an implied history with cells fewer than sessions", ["implied_history", "h_norm"], [0.01]],
    ["a live report without its reaction day", ["live", 0, "reaction_day"], null],
    ["an upcoming report without its expected day", ["upcoming"], [{ report_date: "2026-11-17", session: "after_close" }]],
    ["a past event whose move is a string", ["events", 0, "move"], "0.1"],
    ["a company without a name", ["company"], null],
  ];
  it.each(broken)("refuses %s", (_n, path, value) => {
    const body = clone(csco);
    edit(body, path, value);
    expect(isPayload("companies/CSCO", body)).toBe(false);
  });
  it("accepts a company with no implied history and with no past paths", () => {
    const body = clone(csco);
    edit(body, ["implied_history"], null);
    edit(body, ["price_paths", "paths"], []);
    expect(isPayload("companies/CSCO", body)).toBe(true);
  });
});

describe("formatDayYear", () => {
  it("is a day with its year", () => {
    expect(formatDayYear("2020-11-12")).toBe("Thu,\u00A0Nov\u00A012,\u00A02020");
    expect(formatDayYear("not a date")).toBe("–");
    expect(formatDayYear(null)).toBe("–");
  });
});

describe("plainCompanyName", () => {
  it("leaves out the legal form of a name used as the subject of a sentence", () => {
    expect(plainCompanyName("CISCO SYSTEMS, INC.")).toBe("Cisco Systems");
    expect(plainCompanyName("Apple Inc.")).toBe("Apple");
    expect(plainCompanyName("NVIDIA CORP")).toBe("NVIDIA");
    expect(plainCompanyName("ARM HOLDINGS PLC /UK")).toBe("Arm Holdings");
    expect(plainCompanyName("Applied Materials Inc")).toBe("Applied Materials");
  });
  it("keeps a name that is only a legal form, and nothing for no name", () => {
    expect(plainCompanyName("Inc.")).toBe("Inc.");
    expect(plainCompanyName(null)).toBe("");
  });
});
