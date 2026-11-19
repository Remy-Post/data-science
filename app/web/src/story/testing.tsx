import { QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { vi } from "vitest";
import { createQueryClient, livePath, offlinePath } from "../api";
import { Story } from "../routes/Story";
import { STORY } from "./fixtures";

/** What each resource answers: the real payloads of the fixtures. A test replaces the ones it changes. */
export type Answers = Partial<Record<string, unknown>>;
export const BODIES: Record<string, unknown> = {
  meta: STORY.meta,
  live: STORY.live,
  events: STORY.events,
  surface: STORY.surface,
  validation: STORY.validation,
  health: STORY.health,
  "companies/NVDA": STORY.nvda,
};

const ok = (body: unknown) => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: () => Promise.resolve(body) });
const down = () => Promise.reject(new TypeError("no network in tests"));

/**
 * A fetch that answers the live API (`/api/v1/<name>`) and the offline copy (`/data/v1/<name>.json`) from `bodies`. `live: false`
 * makes the live API unreachable so the offline copy answers; a name set to `null` is missing from both (the API says 404).
 */
export function mockFetch({ bodies = BODIES, live = true, offline = true, stamp }: { bodies?: Record<string, unknown>; live?: boolean; offline?: boolean; stamp?: Record<string, string> } = {}) {
  const fetchMock = vi.fn((url: string) => {
    const isLive = url.startsWith(livePath(""));
    const name = isLive ? url.slice(livePath("").length) : url.slice(offlinePath("").length - ".json".length).replace(/\.json$/, "");
    if (isLive ? !live : !offline) return down();
    const body = bodies[name];
    if (body === null || body === undefined) return Promise.resolve({ ok: false, status: 404, headers: { get: () => "application/json" }, json: () => Promise.resolve({}) });
    const copy = stamp?.[name] ? { ...(body as Record<string, unknown>), generated_at_utc: stamp[name] } : body;
    return Promise.resolve(ok(isLive ? copy : { ...(copy as Record<string, unknown>), source: "static" }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/**
 * An IntersectionObserver the test drives: nothing is near until `intersect` says so. `intersect(el)` reports the element (or every
 * observed one) as intersecting, as the browser does when it comes within the margin.
 */
export function installObserver() {
  const watched = new Set<{ el: Element; callback: IntersectionObserverCallback; observer: IntersectionObserver }>();
  class Fake {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(el: Element) {
      watched.add({ el, callback: this.callback, observer: this as unknown as IntersectionObserver });
    }
    unobserve(el: Element) {
      for (const w of watched) if (w.el === el) watched.delete(w);
    }
    disconnect() {
      for (const w of watched) if (w.observer === (this as unknown as IntersectionObserver)) watched.delete(w);
    }
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal("IntersectionObserver", Fake);
  return {
    /** Everything watched, or the elements matching `selector`, comes near. */
    async intersect(selector?: string) {
      await act(async () => {
        for (const w of [...watched]) {
          if (selector && !w.el.matches(selector)) continue;
          w.callback([{ isIntersecting: true, target: w.el } as IntersectionObserverEntry], w.observer);
        }
        await Promise.resolve();
      });
    },
  };
}

/** The story at "/", with a fresh query client. Rendered inside an awaited `act`, so the chunks that load with it (the break) are settled. */
export async function renderStory() {
  const router = createMemoryRouter([{ path: "/", element: <Story /> }, { path: "/live", element: <p>live</p> }, { path: "/health", element: <p>health</p> }, { path: "/company/:ticker", element: <p>company</p> }], { initialEntries: ["/"] });
  let result: ReturnType<typeof render> | undefined;
  await act(async () => {
    result = render(
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await Promise.resolve();
  });
  if (!result) throw new Error("the story did not render");
  return result;
}
