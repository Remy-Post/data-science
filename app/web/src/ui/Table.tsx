import { useEffect, useId, useRef, useState, type ReactNode } from "react";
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
  /** Names the table for screen readers (and its scroll region, when it scrolls). The visible title is the Figure's. */
  caption: string;
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** While loading with no rows yet, show this many placeholder rows with the real row height. Rows already shown are never replaced by them. */
  loadingRows?: number;
  /** Shown instead of the table when there are no rows. */
  empty?: ReactNode;
};

type ScrollState = { scrollable: boolean; scrolled: boolean; moreRight: boolean };
const NO_SCROLL: ScrollState = { scrollable: false, scrolled: false, moreRight: false };

function readScroll(el: HTMLElement): ScrollState {
  return {
    scrollable: el.scrollWidth > el.clientWidth + 1,
    scrolled: el.scrollLeft > 0,
    moreRight: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
  };
}

const keep = (prev: ScrollState, next: ScrollState) =>
  prev.scrollable === next.scrollable && prev.scrolled === next.scrolled && prev.moreRight === next.moreRight ? prev : next;

/**
 * A data table. The first column is the row header (a `th scope="row"`) and stays put when the table is wider
 * than its container; the container scrolls sideways, is keyboard-focusable only when it really scrolls, and
 * fades its right edge while there is more to see.
 */
export function Table<T>({ caption, columns, rows, rowKey, loadingRows, empty }: TableProps<T>) {
  const captionId = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const [scroll, setScroll] = useState<ScrollState>(NO_SCROLL);
  const loading = (loadingRows ?? 0) > 0 && rows.length === 0;
  const empty_ = !loading && rows.length === 0;

  useEffect(() => {
    const el = scroller.current;
    const tbl = table.current;
    if (!el || !tbl) return;
    const observer = new ResizeObserver(() => {
      setScroll((prev) => keep(prev, readScroll(el)));
    });
    observer.observe(el);
    observer.observe(tbl);
    return () => {
      observer.disconnect();
    };
  }, [empty_]);

  if (empty_) return <>{empty ?? <EmptyState title="Nothing to show." />}</>;

  const kind = (c: Column<T>) => c.kind ?? "text";
  const [first, ...rest] = columns;

  return (
    <>
      <div role="status" className="sr-only">
        {loading ? `Loading ${caption}` : ""}
      </div>
      <div
        ref={scroller}
        className="table-scroll"
        // Only a table that really scrolls is a focusable region, so keyboard users can scroll it.
        {...(scroll.scrollable ? { role: "region", "aria-labelledby": captionId, tabIndex: 0 } : {})}
        data-scrolled={scroll.scrolled ? "" : undefined}
        data-more-right={scroll.moreRight ? "" : undefined}
        onScroll={(event) => {
          const el = event.currentTarget;
          setScroll((prev) => keep(prev, readScroll(el)));
        }}
      >
        <table ref={table} className="data-table" aria-busy={loading || undefined}>
          <caption id={captionId} className="sr-only">
            {caption}
          </caption>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.id} scope="col" data-kind={kind(c)}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading
              ? Array.from({ length: loadingRows ?? 0 }, (_, i) => (
                  <tr key={i} aria-hidden>
                    {first ? (
                      <th scope="row" data-kind={kind(first)}>
                        <span className="skeleton-bar">{first.sample ?? "0000"}</span>
                      </th>
                    ) : null}
                    {rest.map((c) => (
                      <td key={c.id} data-kind={kind(c)}>
                        <span className="skeleton-bar">{c.sample ?? "0000"}</span>
                      </td>
                    ))}
                  </tr>
                ))
              : rows.map((row) => (
                  <tr key={rowKey(row)}>
                    {first ? (
                      <th scope="row" data-kind={kind(first)} data-strong={first.strong ? "" : undefined}>
                        {first.cell(row)}
                      </th>
                    ) : null}
                    {rest.map((c) => (
                      <td key={c.id} data-kind={kind(c)} data-strong={c.strong ? "" : undefined}>
                        {c.cell(row)}
                      </td>
                    ))}
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
