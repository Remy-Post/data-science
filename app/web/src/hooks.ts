import { useCallback, useEffect, useRef, useState } from "react";
import { loadSnapshot, type Loaded } from "./api";
import type { View } from "./types";

/** Current time in ms, refreshed every `ms`; keeps "12 min ago" honest between data refreshes. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

export const VIEWS: readonly View[] = ["live", "results", "data", "runs"];

function parseHash(): View {
  const h = window.location.hash.replace(/^#\/?/, "");
  return (VIEWS as readonly string[]).includes(h) ? (h as View) : "live";
}

/** Hash routing: #/live, #/results, #/data, #/runs. */
export function useHashView(): View {
  const [view, setView] = useState<View>(parseHash);
  useEffect(() => {
    const on = () => setView(parseHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return view;
}

export interface SnapshotState {
  loaded: Loaded | null;
  /** Set when the newest attempt failed on both the API and the static copy. */
  failed: string | null;
  loading: boolean;
  /** Bumps on every successful load, so dependants can refresh alongside. */
  version: number;
  reload: () => void;
}

const REFRESH_MS = 60_000;

export function useSnapshot(): SnapshotState {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const inflight = useRef(false);

  const reload = useCallback(() => {
    if (inflight.current) return;
    inflight.current = true;
    loadSnapshot()
      .then((l) => {
        setLoaded(l);
        setFailed(null);
        setVersion((v) => v + 1);
      })
      .catch((e: unknown) => setFailed(e instanceof Error ? e.message : "load failed"))
      .finally(() => {
        inflight.current = false;
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    reload();
    const id = window.setInterval(reload, REFRESH_MS);
    return () => window.clearInterval(id);
  }, [reload]);

  return { loaded, failed, loading, version, reload };
}
