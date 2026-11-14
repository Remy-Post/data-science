import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
});

// jsdom does not implement scrolling; React Router's ScrollRestoration calls it.
if (typeof window !== "undefined") window.scrollTo = () => undefined;
