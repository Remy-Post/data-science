import { useState, type ReactNode } from "react";
import { EmptyState } from "./EmptyState";

export type Column<T> = {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** `text` is secondary ink, left; `id` is a ticker or hash in the mono face, left; `num` is right-aligned tabular figures. */
  kind?: "text" | "id" | "num";
  /** Bold: for the outcome column only. */
  strong?: boolean;
  /** A typical value, used to size this column's placeholder while loading so the table does not jump when data arrives. */
  sample?: string;
};

type TableProps<T> = {
  /** Names the table for screen readers and its scroll region. The visible title is the Figure's. */
  caption: string;
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** While loading, show this many placeholder rows with the real row height. */
  loadingRows?: number;
  /** Shown instead of the table when there are no rows. */
  empty?: ReactNode;
};

/** A data table. It scrolls inside its own container; its first column stays put while the rest scrolls. */
export function Table<T>({ caption, columns, rows, rowKey, loadingRows, empty }: TableProps<T>) {
  const [scrolled, setScrolled] = useState(false);
  const loading = loadingRows !== undefined && loadingRows > 0;

  if (!loading && rows.length === 0) {
    return <>{empty ?? <EmptyState title="Nothing to show." />}</>;
  }

  return (
    <div
      className="table-scroll"
      role="region"
      aria-label={caption}
      // A scroll region must be keyboard-focusable.
      tabIndex={0}
      data-scrolled={scrolled ? "" : undefined}
      onScroll={(event) => {
        setScrolled(event.currentTarget.scrollLeft > 0);
      }}
    >
      <table className="data-table" aria-busy={loading || undefined}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.id} scope="col" data-kind={c.kind ?? "text"}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: loadingRows }, (_, i) => (
                <tr key={i} aria-hidden>
                  {columns.map((c) => (
                    <td key={c.id} data-kind={c.kind ?? "text"}>
                      <span className="skeleton-bar">{c.sample ?? "0000"}</span>
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((row) => (
                <tr key={rowKey(row)}>
                  {columns.map((c) => (
                    <td key={c.id} data-kind={c.kind ?? "text"} data-strong={c.strong ? "" : undefined}>
                      {c.cell(row)}
                    </td>
                  ))}
                </tr>
              ))}
        </tbody>
      </table>
    </div>
  );
}
