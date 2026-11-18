import type { ReactNode } from "react";
import { Link, useInRouterContext } from "react-router";
import { cx } from "../lib/cx";

/** Where a company's page is. The ticker is encoded, so a symbol with a dot ("BRK.B") stays one path segment. */
export const companyPath = (ticker: string): string => `/company/${encodeURIComponent(ticker)}`;

/**
 * A ticker that links to its company page, set in the mono face (a ticker is one of the two things mono is for). The
 * pseudo-element is a 44 by 44 px target centred on the text, which does not move. Outside a router (a chart drawn on its own in a
 * test) it is a plain link.
 */
export function TickerLink({ ticker, className }: { ticker: string; className?: string }) {
  return <CompanyLink ticker={ticker} className={cx("font-mono font-medium", className)} />;
}

/** A link to a company's page with its own text (a company's name, where the ticker is not what the reader sees); the same 44 px target as {@link TickerLink}. `children` defaults to the ticker. */
export function CompanyLink({ ticker, className, children }: { ticker: string; className?: string; children?: ReactNode }) {
  const inRouter = useInRouterContext();
  const classes = cx(
    "relative underline decoration-hair-strong underline-offset-4 hover:decoration-current after:absolute after:left-1/2 after:top-1/2 after:size-touch after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']",
    className,
  );
  return inRouter ? (
    <Link to={companyPath(ticker)} className={classes}>
      {children ?? ticker}
    </Link>
  ) : (
    <a href={companyPath(ticker)} className={classes}>
      {children ?? ticker}
    </a>
  );
}
