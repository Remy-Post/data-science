import { useId, useState, type ReactNode } from "react";
import { Button } from "./Button";

type FigureProps = {
  /** The finding, as a sentence computed from the data: "In 2 of 4 reports the stock moved more than options had priced." */
  title: ReactNode;
  /** A plain line on how to read it. */
  subtitle?: ReactNode;
  /** The graphic (or a Skeleton, EmptyState or ErrorState while there is none). */
  children: ReactNode;
  /** The same data as a table. When given, a "View as table" toggle switches the body to it. */
  table?: ReactNode;
  /** What was measured, in which unit, on which date, from which source. */
  source?: ReactNode;
  /** Heading level of the title; 2 on a page with no h2 above it, 3 under a chapter heading. */
  headingLevel?: 2 | 3;
};

/** A titled graphic: the finding as the title, how to read it, the body, a table alternative and the source note. */
export function Figure({ title, subtitle, children, table, source, headingLevel = 2 }: FigureProps) {
  const titleId = useId();
  const [showTable, setShowTable] = useState(false);
  const Heading = headingLevel === 2 ? "h2" : "h3";

  return (
    <figure aria-labelledby={titleId}>
      <Heading id={titleId} className="max-w-measure font-serif text-24 font-normal text-balance md:text-32">
        {title}
      </Heading>
      {subtitle ? <p className="mt-2 max-w-measure text-15 text-ink-2">{subtitle}</p> : null}
      <div className="mt-6">{showTable && table ? table : children}</div>
      {table ? (
        <div className="mt-4">
          <Button
            aria-pressed={showTable}
            onClick={() => {
              setShowTable((v) => !v);
            }}
          >
            View as table
          </Button>
        </div>
      ) : null}
      {source ? <figcaption className="mt-4 max-w-measure text-13 text-ink-2">{source}</figcaption> : null}
    </figure>
  );
}
