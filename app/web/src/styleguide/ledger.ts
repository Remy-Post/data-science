// The four most recent scored reports from design/book/index.html (section 4, Tables): the styleguide's sample
// data, real rows and not invented ones. Values are percentage points of absolute move. CSCO's realized move is
// the corrected 6.2: it filed on Nov 12 after the close, so its reaction day is Nov 13 (the book's 1.2 was the
// calendar day, Nov 12).

export type LedgerRow = {
  ticker: string;
  /** Report date (calendar). */
  date: string;
  session: "before open" | "after close";
  b0: number;
  v0: number;
  options: number;
  realized: number;
};

export const LEDGER_ROWS: readonly LedgerRow[] = [
  { ticker: "NBIS", date: "2026-11-12", session: "before open", b0: 10.4, v0: 12.2, options: 13.2, realized: 16.8 },
  { ticker: "AMAT", date: "2026-11-12", session: "after close", b0: 6.5, v0: 8.0, options: 7.4, realized: 2.7 },
  { ticker: "CSCO", date: "2026-11-11", session: "after close", b0: 6.2, v0: 7.2, options: 8.9, realized: 6.2 },
  { ticker: "CRWV", date: "2026-11-10", session: "after close", b0: 14.8, v0: 14.4, options: 18.1, realized: 24.7 },
];

/** The finding for a set of reports, computed from them: how often the stock moved more than options priced. */
export function ledgerFinding(rows: readonly LedgerRow[]): string {
  const more = rows.filter((r) => r.realized > r.options).length;
  return `In ${more} of these ${rows.length} reports the stock moved more than options had priced.`;
}

/** The top of a magnitude axis: the largest value rounded up to the next multiple of ten. The axis starts at zero. */
export function axisMax(rows: readonly LedgerRow[]): number {
  const largest = Math.max(...rows.flatMap((r) => [r.b0, r.v0, r.options, r.realized]));
  return Math.ceil(largest / 10) * 10;
}
