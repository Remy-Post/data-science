import { describe, expect, it, vi } from "vitest";
import { ApiError, fetchResource, livePath, offlinePath } from "./client";

function json(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

describe("fetchResource", () => {
  it("reads the live API first and says so", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({ generated_at: "2026-11-14T14:56:00Z", n: 1 }));
    const result = await fetchResource<{ n: number }>("meta", { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("/api/v1/meta");
    expect(result).toEqual({ data: { generated_at: "2026-11-14T14:56:00Z", n: 1 }, source: "live", generatedAt: "2026-11-14T14:56:00.000Z" });
  });

  it("falls back to the offline copy when the live API is asleep (502)", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
      .mockResolvedValueOnce(json({ n: 2 }, { headers: { "last-modified": "Thu, 12 Nov 2026 01:42:43 GMT" } }));
    const result = await fetchResource<{ n: number }>("live", { fetchImpl });
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([livePath("live"), offlinePath("live")]);
    expect(result.source).toBe("offline");
    expect(result.data).toEqual({ n: 2 });
    expect(result.generatedAt).toBe("2026-11-12T01:42:43.000Z");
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

  it("uses the Date header when the live payload has no time of its own", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({ n: 1 }, { headers: { date: "Sat, 14 Nov 2026 15:00:00 GMT" } }));
    expect((await fetchResource("meta", { fetchImpl })).generatedAt).toBe("2026-11-14T15:00:00.000Z");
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
