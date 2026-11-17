import { useSyncExternalStore } from "react";

// The run token, held in this page's memory and nowhere else: not in localStorage, sessionStorage, a cookie or a URL, and
// never logged. Reloading or closing the page clears it. It lives in a module variable (not component state) only so it
// survives a move between the site's pages within one visit; "Lock" clears it at once.

let token: string | null = null;
const listeners = new Set<() => void>();

const emit = () => {
  listeners.forEach((l) => {
    l();
  });
};

export const runToken = {
  get: (): string | null => token,
  set: (value: string): void => {
    token = value;
    emit();
  },
  clear: (): void => {
    token = null;
    emit();
  },
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The token (null while locked). */
export function useRunToken(): string | null {
  return useSyncExternalStore(subscribe, runToken.get, () => null);
}
