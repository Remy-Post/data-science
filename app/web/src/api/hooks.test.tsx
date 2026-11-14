import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient, useApiResource } from "./hooks";

afterEach(() => {
  vi.unstubAllGlobals();
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={createQueryClient()}>{children}</QueryClientProvider>;
}

describe("useApiResource", () => {
  it("returns the data with its source and generation time", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(JSON.stringify({ generated_at: "2026-11-14T14:56:00Z", rows: [1, 2] }), { headers: { "content-type": "application/json" } }))),
    );
    const { result } = renderHook(() => useApiResource<{ rows: number[] }>("live"), { wrapper });
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(result.current.data?.source).toBe("live");
    expect(result.current.data?.generatedAt).toBe("2026-11-14T14:56:00.000Z");
    expect(result.current.data?.data.rows).toEqual([1, 2]);
  });

  it("does not fetch while disabled", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderHook(() => useApiResource("live", false), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the previous data on screen during a refetch (never a skeleton over data)", () => {
    const defaults = createQueryClient().getDefaultOptions().queries;
    expect(defaults?.placeholderData).toBeTypeOf("function");
  });
});
