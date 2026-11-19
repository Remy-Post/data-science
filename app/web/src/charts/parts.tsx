import { useId, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { formatDay, nbDay } from "../lib/format";
import { ApiError } from "../api";
import { Button, ErrorState, Figure, Mark } from "../ui";
import { MODELS, MODEL_KEYS } from "./types";

/** An axis tick label: 12px, `--ink-3`, tabular figures. */
export function TickLabel({ x, y, anchor = "middle", children }: { x: number; y: number; anchor?: "start" | "middle" | "end"; children: ReactNode }) {
  return (
    <text x={x} y={y} textAnchor={anchor} className="fill-ink-3 font-sans text-12 tnum">
      {children}
    </text>
  );
}

/**
 * A label on the plot (an end label, a direct label): a ground-colour halo is painted under the letters, so a line passing
 * behind it never touches them. Attributes and classes only, no style string.
 */
export function HaloText({ x, y, anchor = "start", className, children }: { x: number; y: number; anchor?: "start" | "middle" | "end"; className: string; children: ReactNode }) {
  return (
    <text x={x} y={y} dy="0.32em" textAnchor={anchor} paintOrder="stroke" strokeWidth={4} strokeLinejoin="round" className={`stroke-bg ${className}`}>
      {children}
    </text>
  );
}

/** Vertical hairline gridlines at the given x positions. */
export function VGrid({ xs, top, bottom }: { xs: readonly number[]; top: number; bottom: number }) {
  return (
    <>
      {xs.map((x) => (
        <line key={x} x1={x} x2={x} y1={top} y2={bottom} className="stroke-hair" strokeWidth={1} />
      ))}
    </>
  );
}

/** Horizontal hairline gridlines at the given y positions. */
export function HGrid({ ys, left, right }: { ys: readonly number[]; left: number; right: number }) {
  return (
    <>
      {ys.map((y) => (
        <line key={y} x1={left} x2={right} y1={y} y2={y} className="stroke-hair" strokeWidth={1} />
      ))}
    </>
  );
}

/**
 * The accessible name and description of a chart's <svg>: the name is the finding, the description says how to read
 * it. Spread `svg` on the element and render `description` beside it.
 */
export function useChartLabel(title: string, how: string): { svg: { "aria-label": string; "aria-describedby": string }; description: ReactNode } {
  const id = useId();
  return { svg: { "aria-label": title, "aria-describedby": id }, description: <p id={id} className="sr-only">{how}</p> };
}

/** The legend: short labels on one line at 390px (B0, v0, Options, Realized). "Realized" is left out when nothing is scored: there is no bar to name. */
export function Legend({ realized = true }: { realized?: boolean }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-13 text-ink-2" data-legend>
      {MODEL_KEYS.map((k) => (
        <li key={k} className="flex items-center gap-2 whitespace-nowrap">
          <Mark kind={MODELS[k].mark} />
          {MODELS[k].name}
        </li>
      ))}
      {realized ? (
        <li className="flex items-center gap-2 whitespace-nowrap">
          <Mark kind="real" />
          Realized
        </li>
      ) : null}
    </ul>
  );
}

/** "before open" / "after close" for the API's session codes. */
export function sessionText(session: string): string {
  if (session === "pre_market") return "before open";
  if (session === "after_close") return "after close";
  if (session === "intraday") return "during trading hours";
  return session.replaceAll("_", " ");
}

/**
 * The source note under a figure: what was measured and in which unit. Where the page has a closing note (the live page's),
 * "data to {day}" and "provisional" are said there once, so a figure's note says only what is particular to the figure; a
 * figure that stands on a page without one passes the as-of day and `provisional`.
 */
export function sourceNote(what: ReactNode, asOf: string | null = null, provisional = false): ReactNode {
  return (
    <>
      {what}
      {asOf ? <> Data to {nbDay(formatDay(asOf))}.</> : null}
      {provisional ? " Provisional: the official scoring is not final." : null}
    </>
  );
}

/**
 * While a chart's data is loading or failed, the figure for that state; null once every query has data. A first load
 * shows the chart's own skeleton, a failure an error that replaces the title and offers to try again.
 */
export function figureState(queries: readonly UseQueryResult[], skeleton: ReactNode, what: string, wide = false): ReactNode {
  if (queries.some((q) => q.isError && !q.data)) {
    return (
      <Figure
        wide={wide}
        state={
          <ErrorState
            title={`Could not load ${what}.`}
            onRetry={() => {
              queries.forEach((q) => void q.refetch());
            }}
          >
            {queries.some((q) => q.error instanceof ApiError && q.error.kind === "malformed") ? "The data could not be read." : "The live API did not answer and there is no usable offline copy."}
          </ErrorState>
        }
      />
    );
  }
  if (queries.some((q) => q.isPending)) return <Figure loading wide={wide}>{skeleton}</Figure>;
  return null;
}

/**
 * Text that changes (a title that follows a stepper) without moving what is below it: every variant is laid out in one
 * cell, the others invisible and hidden from assistive technology, so the cell is as tall as the tallest variant.
 */
export function StableText({ variants, index }: { variants: readonly string[]; index: number }) {
  return (
    <span className="grid">
      {variants.map((text, i) =>
        i === index ? (
          <span key={i} className="col-start-1 row-start-1">
            {text}
          </span>
        ) : (
          <span key={i} aria-hidden inert className="invisible col-start-1 row-start-1">
            {text}
          </span>
        ),
      )}
    </span>
  );
}

/** The same for blocks: every one is laid out in one cell and only the current one is visible, so the cell is as tall as the tallest and stepping never moves what is below. */
export function StableNodes({ items, index, live = false }: { items: readonly ReactNode[]; index: number; live?: boolean }) {
  return (
    <div className="grid">
      {items.map((node, i) =>
        i === index ? (
          <div key={i} className="col-start-1 row-start-1" {...(live ? { role: "status", "aria-live": "polite" as const } : {})}>
            {node}
          </div>
        ) : (
          <div key={i} aria-hidden inert className="invisible col-start-1 row-start-1">
            {node}
          </div>
        ),
      )}
    </div>
  );
}

/** A short list of choices of which one is on (the lens of the event field): pressed buttons, 44px tall, wrapping rather than overflowing. */
export function Segmented<T extends string>({ label, options, value, onChange }: { label: string; options: readonly { id: T; label: string }[]; value: T; onChange: (next: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <Button
          key={o.id}
          aria-pressed={value === o.id}
          onClick={() => {
            onChange(o.id);
          }}
        >
          {o.label}
        </Button>
      ))}
    </div>
  );
}
