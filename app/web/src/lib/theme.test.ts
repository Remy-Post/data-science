import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import script from "../../public/theme-init.js?raw";
import { THEME_KEY, applyPreference, nextPreference, readPreference, resetThemeCache, setPreference } from "./theme";

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  resetThemeCache();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("theme preference", () => {
  it("defaults to system", () => {
    expect(readPreference()).toBe("system");
  });
  it("stores light and dark, applies them, and removes the choice for system", () => {
    setPreference("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
    expect(document.documentElement.dataset["theme"]).toBe("dark");
    setPreference("light");
    expect(document.documentElement.dataset["theme"]).toBe("light");
    setPreference("system");
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
    expect(document.documentElement).not.toHaveAttribute("data-theme");
  });
  it("ignores a stored value it does not know", () => {
    window.localStorage.setItem(THEME_KEY, "sepia");
    expect(readPreference()).toBe("system");
  });
  it("survives storage that throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readPreference()).toBe("system");
    expect(() => {
      setPreference("dark");
    }).not.toThrow();
    expect(document.documentElement.dataset["theme"]).toBe("dark");
  });
  it("cycles system, light, dark", () => {
    expect(nextPreference("system")).toBe("light");
    expect(nextPreference("light")).toBe("dark");
    expect(nextPreference("dark")).toBe("system");
  });
  it("applyPreference only touches the given root", () => {
    const root = document.createElement("div");
    applyPreference("dark", root);
    expect(root.dataset["theme"]).toBe("dark");
    expect(document.documentElement).not.toHaveAttribute("data-theme");
  });
});

describe("public/theme-init.js (runs before first paint)", () => {
  const run = () => {
    // The file is evaluated as the browser would run it: a plain script, no module scope.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
    new Function(script)();
  };
  it("applies a stored light or dark choice with the same key as the app", () => {
    window.localStorage.setItem(THEME_KEY, "dark");
    run();
    expect(document.documentElement.dataset["theme"]).toBe("dark");
    window.localStorage.setItem(THEME_KEY, "light");
    run();
    expect(document.documentElement.dataset["theme"]).toBe("light");
  });
  it("leaves the system setting alone for anything else", () => {
    window.localStorage.setItem(THEME_KEY, "sepia");
    run();
    expect(document.documentElement).not.toHaveAttribute("data-theme");
  });
  it("does not throw when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(run).not.toThrow();
  });
});
