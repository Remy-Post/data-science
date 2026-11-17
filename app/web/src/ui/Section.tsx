import { useId, type ReactNode } from "react";
import { cx } from "../lib/cx";

type SectionProps = {
  /** The section's heading (an h2), set like a figure title so the sections and figures of a page read as siblings. */
  title: ReactNode;
  /** One plain sentence under the title: what is here, or its finding. */
  lead?: ReactNode;
  /** An anchor other pages can link to (`#how-to-read`). */
  id?: string;
  children?: ReactNode;
  /** Replaces the default 4.5rem top margin. */
  className?: string;
};

/**
 * A titled part of a page that is not a chart: a list, a table, definitions. The heading is the same size as a figure
 * title (1.5rem serif), the lead the same as a figure subtitle, and the body starts 1.5rem below: a page of figures and
 * sections has one rhythm.
 */
export function Section({ title, lead, id, children, className }: SectionProps) {
  const headingId = useId();
  return (
    <section id={id} aria-labelledby={headingId} className={cx("w-full", className ?? "mt-18")}>
      <h2 id={headingId} className="max-w-measure font-serif text-24 font-normal text-balance">
        {title}
      </h2>
      {lead ? <p className="mt-2 max-w-measure-15 text-15 text-pretty text-ink-2">{lead}</p> : null}
      {children ? <div className="mt-6">{children}</div> : null}
    </section>
  );
}
