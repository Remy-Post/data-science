import { Link, useInRouterContext } from "react-router";
import { cx } from "../lib/cx";

/** Where a company's page is. The ticker is encoded, so a symbol with a dot ("BRK.B") stays one path segment. */
export const companyPath = (ticker: string): string => `/company/${encodeURIComponent(ticker)}`;

/**
 * A ticker that links to its company page, set in the mono face (a ticker is one of the two things mono is for). The
 * pseudo-element lifts the target to 44px high without moving the text. Outside a router (a chart drawn on its own in a
 * test) it is a plain link.
 */
export function TickerLink({ ticker, className }: { ticker: string; className?: string }) {
  const inRouter = useInRouterContext();
  const classes = cx(
    "relative font-mono font-medium underline decoration-hair-strong underline-offset-4 hover:decoration-current after:absolute after:-inset-x-1 after:-inset-y-3 after:content-['']",
    className,
  );
  return inRouter ? (
    <Link to={companyPath(ticker)} className={classes}>
      {ticker}
    </Link>
  ) : (
    <a href={companyPath(ticker)} className={classes}>
      {ticker}
    </a>
  );
}
