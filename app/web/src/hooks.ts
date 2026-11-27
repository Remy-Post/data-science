// App-wide hooks: the shared clock, hash routing between the four views, and the polled snapshot.
import { useCallback, useEffect, useRef, useState } from "react";
import { loadSnapshot, type Loaded } from "./api";
import type { View } from "./types";

/**
 * Current time in ms, refreshed every `ms`; keeps "12 min ago" honest between data refreshes.
 * The 30 s default is plenty for labels that count minutes; a caller that shows seconds (the Runs page while
 * a job runs) asks for 1000.
 */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // Refresh at once: the first interval tick is `ms` away, and when `ms` changes (30 s to 1 s) the old value
    // could be that stale.
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

/** The views in tab order; also the whitelist of valid hash routes. */
export const VIEWS: readonly View[] = ["live", "results", "data", "runs"];

// Accepts "#/data" and "#data". An unknown or empty hash falls back to Live.
function parseHash(): View {
  const h = window.location.hash.replace(/^#\/?/, "");
  return (VIEWS as readonly string[]).includes(h) ? (h as View) : "live";
}

/**
 * Hash routing: #/live, #/results, #/data, #/runs. A hash keeps the site plain static files (no server rewrite
 * for deep links), and /data/* stays free for the offline copy. The header's tabs are ordinary `#/...` links,
 * so the back button works and a view can be bookmarked.
 */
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
  /** The newest snapshot that loaded; kept when a later refresh fails. */
  loaded: Loaded | null;
  /** Set when the newest attempt failed on both the API and the static copy. */
  failed: string | null;
  /** True until the first attempt has finished, whether it succeeded or not. */
  loading: boolean;
  /** Bumps on every successful load, so dependants can refresh alongside. */
  version: number;
  /** Fetch again now; ignored while a load is already in flight. */
  reload: () => void;
}

/**
 * How often the snapshot is fetched again. The server reuses its snapshot for 30 s (SNAPSHOT_TTL in
 * app/api/server.py), so polling faster would mostly get the same answer.
 */
const REFRESH_MS = 60_000;

/**
 * Loads the snapshot on mount, then every REFRESH_MS. A failed refresh sets `failed` but keeps the previous
 * snapshot in `loaded`, so the page keeps showing data (the header warns). `version` counts successful loads.
 */
export function useSnapshot(): SnapshotState {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  // A ref, not state: reload() must see the current value at once and nothing needs to re-render. It also
  // absorbs the second call StrictMode makes in development, and a "Try again" click during a poll.
  const inflight = useRef(false);

  // No dependencies, so `reload` keeps its identity and the interval effect below is set up only once.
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
