import { Link } from "react-router";
import { companyName } from "../../lib/companyName";
import type { CompanyRow } from "../../lib/companyView";
import { TickerLink } from "../../ui";

type Neighbour = Pick<CompanyRow, "ticker" | "company"> | null;

const Side = ({ label, company }: { label: string; company: Neighbour }) =>
  company ? (
    <li className="flex min-h-touch flex-wrap items-center gap-x-2 text-15">
      <span className="text-ink-2">{label}</span>
      <TickerLink ticker={company.ticker} company={company.company} />
      <span className="text-ink-2">{companyName(company.company)}</span>
    </li>
  ) : null;

/** Where to go from here: back to the live test, and the companies either side of this one by ticker. At the ends of the list there is no one to point to. */
export function Neighbours({ previous, next }: { previous: Neighbour; next: Neighbour }) {
  return (
    <nav aria-label="Other companies">
      <ul className="flex flex-col gap-x-8 gap-y-1 md:flex-row md:flex-wrap">
        <li className="text-15">
          <Link to="/live" className="inline-flex min-h-touch items-center">
            <span className="underline decoration-hair-strong underline-offset-4 hover:decoration-current">Back to the live test</span>
          </Link>
        </li>
        <Side label="Previous:" company={previous} />
        <Side label="Next:" company={next} />
      </ul>
    </nav>
  );
}
