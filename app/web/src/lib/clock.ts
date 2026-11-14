import { useSyncExternalStore } from "react";

// A clock that ticks once a minute, for ages such as "updated 3 minutes ago". The snapshot is the start of
// the current minute, so it is stable between ticks and renders stay pure.
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(() => {
    listeners.forEach((l) => {
      l();
    });
  }, 30_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

function snapshot(): number {
  return Math.floor(Date.now() / 60_000) * 60_000;
}

/** Milliseconds since the epoch, rounded down to the minute. */
export function useMinuteClock(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
