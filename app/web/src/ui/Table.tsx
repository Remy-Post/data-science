import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { EmptyState } from "./EmptyState";

export type Column<T> = {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** `text` is secondary ink, left; `id` is a ticker or hash in the mono face, left; `num` is right-aligned tabular figures. */
  kind?: "text" | "id" | "num";
  /** A text column that never wraps: dates, times and short markers. Every row then keeps one height. */
  nowrap?: boolean;
  /** Bold: for the outcome column only. */
  strong?: boolean;
  /** A typical value, used to size this column's placeholder while loading so the table does not jump when data arrives. */
  sample?: string;
};

type TableProps<T> = {
  /** Names the table for screen readers. The visible title is the Figure's. */
  caption: string;
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** While loading with no rows yet, show this many placeholder rows with the real row height. Rows already shown are never replaced by them. */
  loadingRows?: number;
  /** Shown instead of the table when there are no rows. */
  empty?: ReactNode;
  /**
   * How many leading columns stay put while the rest scrolls: 1 (the row header) or 2. A ledger freezes the
   * ticker and the outcome together, so the outcome is never scrolled away.
   */
  frozen?: 1 | 2;
  /**
   * A table that fits: no scroller, no frozen columns, no fades, no snapping. The chart's essential columns fit at 320px
   * and the chart adds optional columns only where there is room, so nothing is ever scrolled to. The first column is the
   * row header and takes the room that is left; its cell may carry sub-lines (see {@link RowHead}).
   */
  fit?: boolean;
  /** Narrow number columns and a narrow first column (a ticker), so the numbers fit beside the frozen columns on a phone. */
  dense?: boolean;
};

/** What the table measures about itself: whether and where it scrolls, and the frozen columns' real widths. */
type Layout = {
  scrollable: boolean;
  scrolled: boolean;
  moreRight: boolean;
  /** Width of the first column and of all frozen columns, in px (measured, not assumed). */
  frozenOne: number;
  frozenAll: number;
  /** Room added after the last column (a filler column, so the row hairlines run on) so that it, too, can rest against the frozen edge. */
  end: number;
  /** The room beside the frozen columns: a text column is never wider than this; it wraps instead. */
  room: number;
};
const NO_LAYOUT: Layout = { scrollable: false, scrolled: false, moreRight: false, frozenOne: 0, frozenAll: 0, end: 0, room: 0 };

function readLayout(scroller: HTMLElement, table: HTMLElement, frozen: number): Layout {
  // The filler column (aria-hidden) is not one of the table's columns.
  const heads = [...table.querySelectorAll<HTMLElement>("thead th:not([data-filler])")];
  const widths = heads.map((th) => th.offsetWidth);
  const frozenOne = widths[0] ?? 0;
  const frozenAll = widths.slice(0, frozen).reduce((a, b) => a + b, 0);
  const last = widths.length > frozen ? (widths[widths.length - 1] ?? 0) : 0;
  const current = table.querySelector<HTMLElement>("thead th[data-filler]")?.offsetWidth ?? 0;
  // Whatever the browser adds to the scroll extent besides the table (padding, or nothing): measured, not assumed.
  const extra = scroller.scrollWidth - table.offsetWidth;
  const overflows = table.offsetWidth - current > scroller.clientWidth - Math.max(0, extra) + 1;
  // The last column rests against the frozen edge when the scroll extent allows it, so the end of the scroll is a column boundary:
  // add exactly the room the last column needs after it.
  const end = overflows ? Math.max(0, Math.round(scroller.clientWidth - frozenAll - last - extra)) : 0;
  return {
    scrollable: scroller.scrollWidth > scroller.clientWidth + 1,
    scrolled: scroller.scrollLeft > 0,
    moreRight: scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1,
    frozenOne,
    frozenAll,
    end,
    // A text column is never wider than the room beside the frozen columns, less the scroller's own end padding.
    room: Math.max(0, Math.round(scroller.clientWidth - frozenAll - Math.max(0, extra))),
  };
}

const same = (a: Layout, b: Layout) =>
  a.scrollable === b.scrollable && a.scrolled === b.scrolled && a.moreRight === b.moreRight && a.frozenOne === b.frozenOne && a.frozenAll === b.frozenAll && a.end === b.end && a.room === b.room;

/**
 * A data table. The first column is the row header (a `th scope="row"`); the first one or two columns stay put when
 * the table is wider than its container. The container scrolls in whole columns: at every resting position, the very
 * end included, each column sits against the frozen edge, never partly behind it. A short fade at that edge covers
 * the moment of scrolling, and another at the right edge shows there is more (both are overlays, so the scroller's
 * focus ring is never clipped). The scroller is focusable only when it really scrolls and is not loading. Number
 * columns never wrap; a text column wraps rather than grow wider than the room beside the frozen columns.
 */
function ScrollTable<T>({ caption, columns, rows, rowKey, loadingRows, empty, frozen = 1, dense = false }: TableProps<T>) {
    const scroller = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const [layout, setLayout] = useState<Layout>(NO_LAYOUT);
  const loading = (loadingRows ?? 0) > 0 && rows.length === 0;
  const empty_ = !loading && rows.length === 0;

  useEffect(() => {
    const el = scroller.current;
    const tbl = table.current;
    if (!el || !tbl) return;
    const observer = new ResizeObserver(() => {
      setLayout((prev) => {
        const next = readLayout(el, tbl, frozen);
        return same(prev, next) ? prev : next;
      });
    });
    observer.observe(el);
    observer.observe(tbl);
    return () => {
      observer.disconnect();
    };
  }, [empty_, frozen]);

  if (empty_) return <>{empty ?? <EmptyState title="Nothing to show." />}</>;

  const kind = (c: Column<T>) => c.kind ?? "text";
  const [first, ...rest] = columns;
  // Measured sizes reach the stylesheet as custom properties (set through the CSSOM, which the CSP allows).
  const vars = { "--frozen-1": `${layout.frozenOne}px`, "--frozen-w": `${layout.frozenAll}px`, "--end-space": `${layout.end}px`, "--room": `${layout.room}px` } as CSSProperties;

  return (
    <>
      <div role="status" className="sr-only">
        {loading ? `Loading ${caption}` : ""}
      </div>
      <div
        className="table-frame"
        style={vars}
        data-more-right={layout.moreRight ? "" : undefined}
        data-scrolled={layout.scrolled ? "" : undefined}
      >
        <div
          ref={scroller}
          className="table-scroll"
          data-frozen={frozen}
          data-dense={dense ? "" : undefined}
          // A table that really scrolls (and is not a loading placeholder) is a focusable group so a keyboard can scroll it.
          // Its label says what it does; the caption names the table, so no name is announced twice.
          {...(layout.scrollable && !loading ? { role: "group", "aria-label": "Scrolls sideways", tabIndex: 0 } : {})}
          data-scrolled={layout.scrolled ? "" : undefined}
          data-overflow={layout.scrollable ? "" : undefined}
          data-measured={layout.frozenAll > 0 ? "" : undefined}
          data-loading={loading ? "" : undefined}
          onScroll={(event) => {
            const el = event.currentTarget;
            const tbl = table.current;
            if (tbl) {
              setLayout((prev) => {
                const next = readLayout(el, tbl, frozen);
                return same(prev, next) ? prev : next;
              });
            }
          }}
        >
          <table ref={table} className="data-table" aria-busy={loading || undefined}>
            <caption className="sr-only">{caption}</caption>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.id} scope="col" data-kind={kind(c)}>
                    {c.header}
                  </th>
                ))}
                <th aria-hidden data-filler />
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
                      <td data-filler />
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
                        <td key={c.id} data-kind={kind(c)} data-strong={c.strong ? "" : undefined} data-nowrap={c.nowrap ? "" : undefined}>
                          {kind(c) === "text" && !c.nowrap ? <span className="cell-text">{c.cell(row)}</span> : c.cell(row)}
                        </td>
                      ))}
                      <td aria-hidden data-filler />
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
        <span aria-hidden className="table-edge" />
        <span aria-hidden className="table-fade" />
      </div>
    </>
  );
}


/** Two or three lines in a row's first cell (`wrap`: a long name that may take three lines on a phone, `wrapSub`: a sub-line that may take two, which the row keeps room for): the main line, then 12px sub-lines for the date, flag or count that is not the point. */
export function RowHead({ main, sub, mono = false, wrap = false, wrapSub = false }: { main: ReactNode; sub?: readonly ReactNode[]; mono?: boolean; wrap?: boolean; wrapSub?: boolean }) {
  return (
    <span className="block">
      <span className={`${mono ? "font-mono text-13 font-medium" : ""} ${wrap ? "row-main" : ""} block`}>{main}</span>
      {(sub ?? []).map((line, i) => (
        <span key={i} className={`sub-line ${wrapSub ? "sub-wrap" : ""} block font-sans text-12 font-normal text-ink-3`}>
          {line ?? "\u00A0"}
        </span>
      ))}
    </span>
  );
}

/**
 * A data table. In `fit` mode it never scrolls sideways: it is as wide as its container, number columns take their own
 * width and the row header takes the rest (and wraps). Otherwise it is the scrolling table with frozen columns.
 */
export function Table<T>(props: TableProps<T>) {
  return props.fit ? <FitTable {...props} /> : <ScrollTable {...props} />;
}

function FitTable<T>({ caption, columns, rows, rowKey, empty }: TableProps<T>) {
  if (rows.length === 0) return <>{empty ?? <EmptyState title="Nothing to show." />}</>;
  const kind = (c: Column<T>) => c.kind ?? "text";
  const [first, ...rest] = columns;
  return (
    <div className="table-fit">
      <table className="data-table data-table-fit">
        <caption className="sr-only">{caption}</caption>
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
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {first ? (
                <th scope="row" data-kind={kind(first)} data-strong={first.strong ? "" : undefined}>
                  {first.cell(row)}
                </th>
              ) : null}
              {rest.map((c) => (
                <td key={c.id} data-kind={kind(c)} data-strong={c.strong ? "" : undefined} data-nowrap={c.nowrap ? "" : undefined}>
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
