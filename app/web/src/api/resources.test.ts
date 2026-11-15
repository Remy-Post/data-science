import { describe, expect, it } from "vitest";
import liveJson from "../charts/__fixtures__/live.json";
import metaJson from "../charts/__fixtures__/meta.json";
import validationJson from "../charts/__fixtures__/validation.json";
import { isPayload } from "./resources";
import { fetchResource, ApiError } from "./client";

const clone = <T>(v: T): T => structuredClone(v);

const GONE = Symbol("delete");
type Path = (string | number)[];
/** Sets (or deletes) the value at a path inside a parsed payload. */
function edit(root: unknown, path: Path, value: unknown): void {
  let at = root as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  const last = path[path.length - 1]!;
  if (value === GONE) Reflect.deleteProperty(at, last);
  else at[last] = value;
}

describe("isPayload, the nested fields the charts read", () => {
  it("accepts the real payloads", () => {
    expect(isPayload("live", liveJson)).toBe(true);
    expect(isPayload("meta", metaJson)).toBe(true);
    expect(isPayload("validation", validationJson)).toBe(true);
  });

  const broken: [string, "live" | "meta" | "validation", Path, unknown][] = [
    ["a report that is not an object", "live", ["reports", 0], null],
    ["a report without its ticker", "live", ["reports", 0, "ticker"], GONE],
    ["a report whose realized move is a string", "live", ["reports", 0, "realized"], "0.1"],
    ["predictions that are not numbers", "live", ["reports", 0, "predictions"], { B0: "x" }],
    ["reports that are not a list", "live", ["reports"], {}],
    ["a scoreboard with no common set", "live", ["scoreboard", "common"], GONE],
    ["a common set whose n is missing", "live", ["scoreboard", "common", "n"], GONE],
    ["a common set whose scores are not numbers", "live", ["scoreboard", "common", "mae"], { B0: "x" }],
    ["an own score that is not an object", "live", ["scoreboard", "own", "B0"], 3],
    ["a running-error point without its scores", "live", ["running_error", 0, "mae"], GONE],
    ["a running-error score that is null", "live", ["running_error", 0, "mae", "B0"], null],
    ["a common set whose scores miss a predictor", "live", ["scoreboard", "common", "mae"], { B0: 0.03, v0: 0.04 }],
    ["an own map that misses a predictor", "live", ["scoreboard", "own"], { B0: { n: 1, n_unconfirmed: 0, mae: 0.03 } }],
    ["a running-error point whose scores miss a predictor", "live", ["running_error", 0, "mae"], { B0: 0.03, implied: 0.03 }],
    ["a running-error point whose day is not a calendar date", "live", ["running_error", 0, "reaction_day"], "2026-02-30"],
    ["a live window without sessions", "meta", ["live_window", "sessions"], GONE],
    ["a live window that does not say how many sessions are done", "meta", ["live_window", "sessions_done"], GONE],
    ["a live window whose start is not a calendar date", "meta", ["live_window", "start"], "2026-13-01"],
    ["a live window whose end is not a calendar date", "meta", ["live_window", "end"], "Dec 11"],
    ["a live window whose end precedes its start", "meta", ["live_window", "end"], "2026-11-03"],
    ["a live window whose session count disagrees with its list", "meta", ["live_window", "sessions"], 26],
    ["a live window with a fractional number of sessions done", "meta", ["live_window", "sessions_done"], 1.5],
    ["a live window with a negative number of sessions done", "meta", ["live_window", "sessions_done"], -1],
    ["a test whose Holm-adjusted p-value is a string", "validation", ["tests", 0, "p_holm"], "1.0"],
    ["a test without its report count", "validation", ["tests", 0, "n"], GONE],
    ["a test whose mean difference is a string", "validation", ["tests", 0, "mean_diff"], "0.1"],
    ["a live window with more sessions done than sessions", "meta", ["live_window", "sessions_done"], 28],
    ["a session list out of order", "meta", ["live_window", "session_dates", 1], "2026-11-03"],
    ["a session list with a day twice", "meta", ["live_window", "session_dates", 1], "2026-11-04"],
    ["a live window without its session list", "meta", ["live_window", "session_dates"], GONE],
    ["a session list with a non-date", "meta", ["live_window", "session_dates", 0], "Nov 4"],
    ["a report whose reaction day is not a calendar date", "live", ["reports", 0, "reaction_day"], "soon"],
    ["a report whose report date is not a calendar date", "live", ["reports", 0, "report_date"], "2026-02-30"],
    ["a regression row without its frozen flag", "validation", ["regression", 0, "frozen_for_live_test"], GONE],
    ["live model rows that are not a map of names", "validation", ["live_model_rows"], { v0: 3 }],
    ["a live window whose start is a number", "meta", ["live_window", "start"], 20261104],
    ["models that are not a list", "meta", ["models"], "none"],
    ["a regression row without its model", "validation", ["regression", 0, "model"], GONE],
    ["a test whose p-value is a string", "validation", ["tests", 0, "p_value"], "0.4"],
    ["tests that are null", "validation", ["tests"], null],
  ];

  it.each(broken)("refuses %s", (_name, resource, path, value) => {
    const body = clone(resource === "live" ? liveJson : resource === "meta" ? metaJson : validationJson);
    edit(body, path, value);
    expect(isPayload(resource, body)).toBe(false);
  });

  it("accepts the nulls the API allows (a report not yet scored, a model with no prediction, a missing interval)", () => {
    const live = clone(liveJson);
    edit(live, ["reports", 0, "realized"], null);
    edit(live, ["reports", 0, "implied"], null);
    edit(live, ["reports", 0, "predictions", "v0"], null);
    expect(isPayload("live", live)).toBe(true);
    const validation = clone(validationJson);
    edit(validation, ["tests", 0, "ci95_low"], null);
    expect(isPayload("validation", validation)).toBe(true);
  });
});

describe("a malformed payload becomes a clear error, never a throw inside a chart", () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  it("falls back to the offline copy, then fails with an ApiError", async () => {
    const bad = clone(liveJson);
    edit(bad, ["scoreboard", "common"], GONE);
    const fetchImpl = (): Promise<Response> => Promise.resolve(json(bad));
    const error = await fetchResource("live", { fetchImpl }).catch((e: unknown) => e);
    if (!(error instanceof ApiError)) throw new Error("expected an ApiError");
    expect(error.message).toMatch(/did not answer a live payload/);
  });
  it("uses a good offline copy when the live payload is malformed", async () => {
    const bad = clone(liveJson);
    edit(bad, ["reports", 0, "ticker"], 5);
    const calls: string[] = [];
    const fetchImpl = (url: string | URL | Request): Promise<Response> => {
      const u = typeof url === "string" ? url : "";
      calls.push(u);
      return Promise.resolve(json(u.startsWith("/api/") ? bad : liveJson));
    };
    const result = await fetchResource("live", { fetchImpl });
    expect(result.source).toBe("offline");
    expect(calls).toEqual(["/api/v1/live", "/data/v1/live.json"]);
  });
});
