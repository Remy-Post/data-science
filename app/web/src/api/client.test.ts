import { describe, expect, it, vi } from "vitest";
import { ApiError, fetchResource, keepAfterFailure, livePath, offlinePath, preferNewer, type ApiResult } from "./client";

function json(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

describe("fetchResource", () => {
  it("reads the live API first and takes the times from the payload", async () => {
    const body = { generated_at_utc: "2026-11-14T14:56:00Z", data_as_of: "2026-11-14T14:50:00Z", n: 1 };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json(body));
    const result = await fetchResource<{ n: number }>("meta", { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("/api/v1/meta");
    expect(result).toEqual({ data: body, source: "live", generatedAt: "2026-11-14T14:56:00Z", dataAsOf: "2026-11-14T14:50:00Z" });
  });

  it("falls back to the offline copy when the live API is asleep (502)", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
      .mockResolvedValueOnce(json({ n: 2, data_as_of: "2026-11-12" }));
    const result = await fetchResource<{ n: number }>("live", { fetchImpl });
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([livePath("live"), offlinePath("live")]);
    expect(result.source).toBe("offline");
    expect(result.data).toEqual({ n: 2, data_as_of: "2026-11-12" });
    expect(result.dataAsOf).toBe("2026-11-12");
    expect(result.generatedAt).toBeNull();
  });

  it("falls back on a network error", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(json({ ok: true }));
    expect((await fetchResource("meta", { fetchImpl })).source).toBe("offline");
  });

  it("treats an HTML page (the dev server's SPA fallback) as not live", async () => {
    const html = () => new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html" } });
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(html()));
    await expect(fetchResource("meta", { fetchImpl })).rejects.toThrow(/did not answer JSON/);
  });

  it("never takes a time from an HTTP header: no payload time means no time", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ n: 1 }, { headers: { date: "Sat, 14 Nov 2026 15:00:00 GMT", "last-modified": "Thu, 12 Nov 2026 01:42:43 GMT" } }));
    const result = await fetchResource("meta", { fetchImpl });
    expect(result.generatedAt).toBeNull();
    expect(result.dataAsOf).toBeNull();
  });

  it("ignores a payload time that is not an ISO date or an ISO timestamp with a zone", async () => {
    for (const body of [{ generated_at_utc: "soon", data_as_of: 5 }, { generated_at_utc: "2026-11-12T01:42:43", data_as_of: "Nov 12" }, { generated_at_utc: "1", data_as_of: "" }]) {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json(body));
      const result = await fetchResource("meta", { fetchImpl });
      expect([result.generatedAt, result.dataAsOf]).toEqual([null, null]);
    }
  });

  it("falls back to the offline copy when the live API hangs past its timeout", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url, init) =>
      (typeof url === "string" ? url : "").startsWith("/api/")
        ? new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("aborted", "AbortError"));
            });
          })
        : Promise.resolve(json({ n: 3 })),
    );
    const result = await fetchResource("meta", { fetchImpl, liveTimeoutMs: 20 });
    expect(result.source).toBe("offline");
  });

  it("gives up on both attempts within the two timeouts", async () => {
    const hang = (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    const started = Date.now();
    await expect(fetchResource("meta", { fetchImpl: vi.fn<typeof fetch>().mockImplementation(hang), liveTimeoutMs: 20, offlineTimeoutMs: 30 })).rejects.toBeInstanceOf(ApiError);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("does not need AbortSignal.any or AbortSignal.timeout (older Safari)", async () => {
    vi.stubGlobal("AbortSignal", class extends EventTarget {});
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({ n: 1 }));
    expect((await fetchResource("meta", { fetchImpl })).source).toBe("live");
    vi.unstubAllGlobals();
  });

  it("reports both attempts when neither works", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(new Response("nope", { status: 404 })));
    const error = await fetchResource("companies/ZZZZ", { fetchImpl }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(404);
    expect((error as ApiError).attempts).toEqual(["/api/v1/companies/ZZZZ", "/data/v1/companies/ZZZZ.json"]);
  });

  it("does not fall back when the caller has gone away", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(() => {
      controller.abort();
      return Promise.reject(new DOMException("aborted", "AbortError"));
    });
    await expect(fetchResource("meta", { fetchImpl, signal: controller.signal })).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("refuses names that could leave /api/v1", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    for (const name of ["../secret", "a/../b", "a b", "", "/meta", "meta?x=1"]) {
      await expect(fetchResource(name, { fetchImpl })).rejects.toThrow(/Not a resource name/);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("preferNewer", () => {
  const result = (source: ApiResult<number>["source"], dataAsOf: string | null, generatedAt: string | null = null): ApiResult<number> => ({ data: 1, source, dataAsOf, generatedAt });

  it("takes the first result", () => {
    const next = result("offline", null);
    expect(preferNewer(undefined, next)).toBe(next);
  });
  it("always takes live data", () => {
    const next = result("live", "2026-11-01");
    expect(preferNewer(result("live", "2026-11-14"), next)).toBe(next);
    expect(preferNewer(result("last-live", "2026-11-14"), next)).toBe(next);
  });
  it("keeps live data over an offline copy that is not newer, and stops calling it live", () => {
    const live = result("live", "2026-11-14", "2026-11-14T15:00:00Z");
    const kept = preferNewer(live, result("offline", "2026-11-13", "2026-11-13T15:00:00Z"));
    expect(kept).toEqual({ ...live, source: "last-live" });
    expect(preferNewer(live, result("offline", null)).source).toBe("last-live");
  });
  it("breaks a data_as_of tie (they are dates) by generated_at_utc", () => {
    const live = result("live", "2026-11-14", "2026-11-14T15:00:00Z");
    const fresher = result("offline", "2026-11-14", "2026-11-14T15:05:00Z");
    const older = result("offline", "2026-11-14", "2026-11-14T14:00:00Z");
    expect(preferNewer(live, fresher)).toBe(fresher);
    expect(preferNewer(live, older).source).toBe("last-live");
    // The same moment is not newer.
    expect(preferNewer(live, result("offline", "2026-11-14", "2026-11-14T15:00:00Z")).source).toBe("last-live");
    // No generated time on one side: not provably newer, so the data on screen stays.
    expect(preferNewer(live, result("offline", "2026-11-14", null)).source).toBe("last-live");
  });
  it("takes an offline copy with a strictly later data_as_of", () => {
    const next = result("offline", "2026-11-15");
    expect(preferNewer(result("live", "2026-11-14"), next)).toBe(next);
  });
  it("keeps last-live data until something newer arrives", () => {
    const kept = result("last-live", "2026-11-14", "2026-11-14T15:00:00Z");
    expect(preferNewer(kept, result("offline", "2026-11-12"))).toBe(kept);
  });
  it("replaces one offline copy with another", () => {
    const next = result("offline", "2026-11-12");
    expect(preferNewer(result("offline", "2026-11-14"), next)).toBe(next);
  });
});

describe("keepAfterFailure", () => {
  it("relabels live data as last-live and leaves other data as it was", () => {
    const live: ApiResult<number> = { data: 1, source: "live", dataAsOf: null, generatedAt: null };
    expect(keepAfterFailure(live).source).toBe("last-live");
    const offline: ApiResult<number> = { ...live, source: "offline" };
    expect(keepAfterFailure(offline)).toBe(offline);
  });
});
