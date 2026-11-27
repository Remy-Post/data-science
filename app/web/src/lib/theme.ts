import { useSyncExternalStore } from "react";

// Theme preference: follow the system, or force light or dark. It is stored locally. src/theme-init.js (built
// as a fingerprinted script under /assets/) applies the stored choice before first paint with the same key and
// the same rule; main.tsx applies it again on mount, so the page and the toggle agree even if that script failed.

export type ThemePreference = "system" | "light" | "dark";
export const THEME_KEY = "earnings-theme";
export const THEME_ORDER: readonly ThemePreference[] = ["system", "light", "dark"];

const listeners = new Set<() => void>();
let current: ThemePreference | null = null;

function isPreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

/** The stored choice. Storage can be blocked or throw (private windows, blocked site data): then it is "system". */
export function readPreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    return isPreference(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

/** Apply a choice to the page: `data-theme` is set for light and dark and removed for system. */
export function applyPreference(preference: ThemePreference, root: HTMLElement = document.documentElement): void {
  if (preference === "system") delete root.dataset["theme"];
  else root.dataset["theme"] = preference;
  syncThemeColor(preference, root);
}

/**
 * The browser's toolbar colour (the theme-color metas in index.html) follows the page: under "system" each meta keeps its own
 * colour for its prefers-color-scheme; a forced theme sets both to that theme's ground, read from the live --bg token.
 */
function syncThemeColor(preference: ThemePreference, root: HTMLElement): void {
  const metas = root.ownerDocument.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  const forced = preference === "system" ? "" : getComputedStyle(root).getPropertyValue("--bg").trim();
  metas.forEach((meta) => {
    meta.dataset["system"] ??= meta.content;
    meta.content = forced || (meta.dataset["system"] ?? meta.content);
  });
}

export function setPreference(preference: ThemePreference): void {
  current = preference;
  try {
    if (preference === "system") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, preference);
  } catch {
    // The choice still applies for this visit.
  }
  applyPreference(preference);
  listeners.forEach((l) => {
    l();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_KEY || event.key === null) {
      current = readPreference();
      applyPreference(current);
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getSnapshot(): ThemePreference {
  current ??= readPreference();
  return current;
}

export function useThemePreference(): readonly [ThemePreference, (next: ThemePreference) => void] {
  const preference = useSyncExternalStore(subscribe, getSnapshot, () => "system" as const);
  return [preference, setPreference] as const;
}

/** For tests: forget the cached value. */
export function resetThemeCache(): void {
  current = null;
}

export function nextPreference(preference: ThemePreference): ThemePreference {
  const index = THEME_ORDER.indexOf(preference);
  return THEME_ORDER[(index + 1) % THEME_ORDER.length] ?? "system";
}
