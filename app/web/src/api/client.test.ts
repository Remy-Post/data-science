import { describe, expect, it, vi } from "vitest";
import { ApiError, fetchResource, livePath, offlinePath, preferNewer, type ApiResult } from "./client";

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

  it("ignores a payload time that is not a time", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({ generated_at_utc: "soon", data_as_of: 5 }));
    const result = await fetchResource("meta", { fetchImpl });
    expect([result.generatedAt, result.dataAsOf]).toEqual([null, null]);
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
  const result = (source: "live" | "offline", dataAsOf: string | null, generatedAt: string | null = null): ApiResult<number> => ({ data: 1, source, dataAsOf, generatedAt });

  it("takes the first result", () => {
    const next = result("offline", null);
    expect(preferNewer(undefined, next)).toBe(next);
  });
  it("always takes live data", () => {
    const next = result("live", "2026-11-01T00:00:00Z");
    expect(preferNewer(result("live", "2026-11-14T00:00:00Z"), next)).toBe(next);
  });
  it("never replaces live data with an offline copy that is not newer", () => {
    const live = result("live", "2026-11-14T15:00:00Z");
    expect(preferNewer(live, result("offline", "2026-11-14T14:55:00Z"))).toBe(live);
    expect(preferNewer(live, result("offline", "2026-11-14T15:00:00Z"))).toBe(live);
    expect(preferNewer(live, result("offline", null))).toBe(live);
  });
  it("does take an offline copy that is strictly newer", () => {
    const next = result("offline", "2026-11-14T16:00:00Z");
    expect(preferNewer(result("live", "2026-11-14T15:00:00Z"), next)).toBe(next);
  });
  it("replaces one offline copy with another", () => {
    const next = result("offline", "2026-11-12T00:00:00Z");
    expect(preferNewer(result("offline", "2026-11-14T00:00:00Z"), next)).toBe(next);
  });
});
