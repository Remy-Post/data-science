import type { ComponentProps, ReactNode } from "react";
import { EmptyState, Table } from "../ui";

/** The shape of a table while it loads: a header bar and rows at the real row height, in flat bars. */
export function TableSkeleton({ rows, label }: { rows: number; label: string }) {
  return (
    <div role="status" className="max-w-chart">
      <span className="sr-only">{label}</span>
      <div aria-hidden>
        <div className="border-b border-hair-strong border-t border-t-ink py-3 text-12">
          <span className="skeleton-bar w-24">&nbsp;</span>
        </div>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className={`flex h-12 items-center justify-between ${i === 0 ? "" : "border-t border-hair"}`}>
            <span className="skeleton-bar h-3 w-3/5" />
            <span className="skeleton-bar h-3 w-12" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** A table of the page at the figure measure (45rem), filling it. */
export function PageTable<T>(props: ComponentProps<typeof Table<T>>) {
  return (
    <div className="table-fill max-w-chart">
      <Table {...props} fit />
    </div>
  );
}

export const Empty = ({ title }: { title: string }) => <EmptyState title={title} className="max-w-chart" />;

/** The note under a table: what its columns mean, the rule behind a word, the date it was judged. */
export function TableNote({ children }: { children: ReactNode }) {
  return <p className="mt-4 max-w-measure-13 text-13 text-pretty text-ink-2">{children}</p>;
}
