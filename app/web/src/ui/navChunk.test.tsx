import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../api";
import { stubFetch } from "../routes/testing";
import { Nav } from ".";

// The nav loads its judgement (lib/pipeline) as a chunk of its own after the page has loaded. Here that chunk cannot be loaded, as when a
// deploy has replaced it or the reader went offline: the import rejects.
const chunk = vi.hoisted(() => ({ tried: 0 }));
vi.mock("../lib/pipeline", () => {
  chunk.tried += 1;
  throw new Error("Failed to fetch dynamically imported module");
});

// Vitest runs in Node, where a promise rejection nobody handled is reported on `process` (the app's types do not include Node's).
type Listener = (reason: unknown) => void;
const node = (globalThis as unknown as { process: { on: (event: string, l: Listener) => void; off: (event: string, l: Listener) => void } }).process;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Nav when the judgement's chunk cannot be loaded", () => {
  it("says nothing, raises no error, and never asks for the health payload", async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    node.on("unhandledRejection", onRejection);
    try {
      const fetch = stubFetch({ "/api/v1/health": { generated_at_utc: "2026-11-19T13:51:15Z" } });
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter initialEntries={["/live"]}>
            <Nav />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await waitFor(() => {
        expect(chunk.tried).toBeGreaterThan(0);
      });
      // Long enough for a query that was enabled to have asked, and for a rejection that was not caught to be reported.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(rejections).toEqual([]);
      expect(fetch.calls.some((c) => c.url.includes("health"))).toBe(false);
      expect(screen.getByRole("link", { name: "Data" }).querySelector("svg")).toBeNull();
    } finally {
      node.off("unhandledRejection", onRejection);
    }
  });
});
