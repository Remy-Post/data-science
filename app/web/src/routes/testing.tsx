import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { vi } from "vitest";
import { createQueryClient } from "../api";
import { routes } from "../router";

/** What a stubbed URL answers: a JSON body (200), `{ status, body? }` for another status, or a function that builds the Response. Any value will do, so it is `unknown`. */
export type Answer = unknown;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * Stubs `fetch` for a test. Keys are URL paths without the query (`/api/v1/live`, `/data/v1/live.json`). A path with no
 * entry fails the way an unreachable server does (a network error), so "the API is down" is the default. A key that maps
 * to `{ status }` answers that status. Every call is recorded in `calls`.
 */
export function stubFetch(answers: Record<string, Answer>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    const answer = answers[url.replace(/\?.*$/, "")];
    if (answer === undefined) return Promise.reject(new TypeError("no network in tests"));
    if (typeof answer === "function") return Promise.resolve((answer as (i: RequestInit | undefined) => Response | Promise<Response>)(init));
    if (typeof answer === "object" && answer !== null && "status" in answer) {
      const { status, body } = answer as { status: number; body?: unknown };
      return Promise.resolve(json(body ?? {}, status));
    }
    return Promise.resolve(json(answer));
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn };
}

/** The whole app (shell, footer, router) at a path, with its own query client. */
export function renderApp(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const result = render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, ...result };
}

/** A viewport `px` wide for `matchMedia`: (min-width: N) matches when N <= px. */
export function stubViewport(px: number) {
  vi.stubGlobal("matchMedia", (query: string) => {
    // A breakpoint in px or rem (useMinWidth writes rem: px / 16).
    const m = /min-width:\s*([\d.]+)(px|rem)/.exec(query);
    const min = m?.[1] === undefined ? undefined : Number(m[1]) * (m[2] === "rem" ? 16 : 1);
    return { matches: min !== undefined && min <= px, media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
  });
}
