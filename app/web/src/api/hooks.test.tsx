import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient, useApiResource } from "./hooks";
import { payload } from "./testing";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** One client for the whole test, kept across re-renders (a new client per render would empty the cache). */
function makeWrapper() {
  const client = createQueryClient();
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

describe("useApiResource", () => {
  it("returns the data with its source and the payload's times", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse(payload("live", { generated_at_utc: "2026-11-14T14:56:00Z", data_as_of: "2026-11-14", warnings: ["a", "b"] })))));
    const { result } = renderHook(() => useApiResource("live"), { wrapper: makeWrapper() });
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(result.current.data?.source).toBe("live");
    expect(result.current.data?.generatedAt).toBe("2026-11-14T14:56:00Z");
    expect(result.current.data?.dataAsOf).toBe("2026-11-14");
    expect(result.current.data?.data.warnings).toEqual(["a", "b"]);
  });

  it("does not fetch while disabled", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderHook(() => useApiResource("live", false), { wrapper: makeWrapper() });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("starts empty and loading when the key changes: one resource's data is never shown for another", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => (url.includes("NVDA") ? Promise.resolve(jsonResponse(payload("companies/NVDA", { ticker: "NVDA" }))) : new Promise<Response>(() => undefined))),
    );
    const { result, rerender } = renderHook(({ name }) => useApiResource(name), { wrapper: makeWrapper(), initialProps: { name: "companies/NVDA" as const } });
    await waitFor(() => {
      expect(result.current.data?.data.ticker).toBe("NVDA");
    });
    rerender({ name: "companies/AAPL" as never });
    expect(result.current.data).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
  });

  it("asks again every minute, so a tab left open stops saying live after the API goes down", () => {
    expect(createQueryClient().getDefaultOptions().queries?.refetchInterval).toBe(60_000);
  });

  it("does not retry a failure: one attempt is the live API and then the offline copy", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response("nope", { status: 404 })));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useApiResource("companies/ZZZZ"), { wrapper: makeWrapper() });
    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.error?.status).toBe(404);
  });

  it("keeps the data on screen after a failed refetch and no longer calls it live", async () => {
    let fail = false;
    vi.stubGlobal("fetch", vi.fn(() => (fail ? Promise.reject(new TypeError("down")) : Promise.resolve(jsonResponse(payload("live", { data_as_of: "2026-11-14", provisional: true }))))));
    const { result } = renderHook(() => useApiResource("live"), { wrapper: makeWrapper() });
    await waitFor(() => {
      expect(result.current.data?.source).toBe("live");
    });
    fail = true;
    await result.current.refetch();
    await waitFor(() => {
      expect(result.current.data?.source).toBe("last-live");
    });
    expect(result.current.data?.data.provisional).toBe(true);
    expect(result.current.isError).toBe(false);
  });
});
