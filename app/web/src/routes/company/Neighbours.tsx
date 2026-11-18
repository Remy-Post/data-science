import { Link } from "react-router";
import { companyName } from "../../lib/companyName";
import type { CompanyRow } from "../../lib/companyView";
import { TickerLink } from "../../ui";

type Neighbour = Pick<CompanyRow, "ticker" | "company"> | null;

/** One side: the word and the ticker link on a line, the company's name under it. With no one on this side the cell stays, empty, so the other keeps its place. */
const Side = ({ label, company }: { label: string; company: Neighbour }) => (
  <li>
    {company ? (
      <>
        <p className="flex min-h-touch items-center gap-2 text-15">
          <span className="text-ink-2">{label}</span>
          <TickerLink ticker={company.ticker} company={company.company} />
        </p>
        <p className="text-15 text-pretty text-ink-2">{companyName(company.company)}</p>
      </>
    ) : null}
  </li>
);

/**
 * Where to go from here, in one shape at every width: "Back to the live test" on a line of its own, then a grid of two columns, the previous
 * company (by ticker) on the left and the next on the right. At either end of the list the empty side keeps its column.
 */
export function Neighbours({ previous, next }: { previous: Neighbour; next: Neighbour }) {
  return (
    <nav aria-label="Other companies">
      <p className="text-15">
        <Link to="/live" className="inline-flex min-h-touch items-center">
          <span className="underline decoration-hair-strong underline-offset-4 hover:decoration-current">Back to the live test</span>
        </Link>
      </p>
      <ul className="mt-3 grid grid-cols-2 gap-x-6">
        <Side label="Previous" company={previous} />
        <Side label="Next" company={next} />
      </ul>
    </nav>
  );
}
