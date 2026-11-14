import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
});

// jsdom does not implement scrolling; React Router's ScrollRestoration calls it.
if (typeof window !== "undefined") window.scrollTo = () => undefined;

// jsdom has no ResizeObserver; layout is not measured in unit tests.
if (typeof window !== "undefined") {
  window.ResizeObserver = class {
    observe() {
      /* no layout in jsdom */
    }
    unobserve() {
      /* no layout in jsdom */
    }
    disconnect() {
      /* no layout in jsdom */
    }
  };
}
