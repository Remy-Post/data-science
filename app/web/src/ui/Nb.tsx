import type { ReactNode } from "react";

/** Keeps a compound together on one line ("Nasdaq-100", "quota-free", "92.6 pts"): things that belong together never break apart. */
export function Nb({ children }: { children: ReactNode }) {
  return <span className="whitespace-nowrap">{children}</span>;
}
