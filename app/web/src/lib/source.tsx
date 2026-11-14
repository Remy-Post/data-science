import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ApiSource } from "../api/client";

// What data the page on screen is showing, for the footer: whether it is live or the offline copy and the
// moment it describes. A page that loads data reports it with `useReportSource`; the footer shows it.

export type ReportedSource = { source: ApiSource; dataAsOf: string | null };

type Store = { value: ReportedSource | null; set: (next: ReportedSource | null) => void };
const SourceContext = createContext<Store>({ value: null, set: () => undefined });

export function SourceProvider({ children }: { children: ReactNode }) {
  const [value, set] = useState<ReportedSource | null>(null);
  const store = useMemo(() => ({ value, set }), [value]);
  return <SourceContext value={store}>{children}</SourceContext>;
}

/** The source the current page reported, or null. */
export function useReportedSource(): ReportedSource | null {
  return useContext(SourceContext).value;
}

/** Report where this page's data came from (pass null while there is none). Cleared when the page goes away. */
export function useReportSource(source: ApiSource | null, dataAsOf: string | null): void {
  const { set } = useContext(SourceContext);
  useEffect(() => {
    set(source ? { source, dataAsOf } : null);
    return () => {
      set(null);
    };
  }, [set, source, dataAsOf]);
}
