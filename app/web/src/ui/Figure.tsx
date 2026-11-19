import { createContext, useContext, useId, useState, type ReactElement, type ReactNode } from "react";
import { nbsp } from "../lib/format";
import { Button } from "./Button";

/** A number stays with its noun and unit ("4.2 times", "3 points"): text a figure is given as a string is bound before it is set. */
const bind = (node: ReactNode): ReactNode => (typeof node === "string" ? nbsp(node) : node);

/**
 * How a figure's title is set. `serif` is the finding in the serif at 1.5rem (every page but the story). `caption` is for a figure inside a
 * chapter whose own finding is the chapter's one claim: the title becomes a caption, in the sans at 1.0625rem, medium, in ink, at the text
 * measure, and is still the figure's heading element.
 */
export type FigureTitleStyle = "serif" | "caption";
const TitleStyle = createContext<FigureTitleStyle>("serif");
/** Provides the title style to every figure below it (the story's chapters set `caption`). */
export const FigureTitleStyleProvider = TitleStyle.Provider;

type FigureProps = {
  /** The finding, as a sentence computed from the data: "In 2 of these 4 reports the stock moved more than options had priced." */
  title?: ReactNode;
  /** For a figure that has no title of its own (a figure under a sentence of its page): its accessible name. */
  label?: string;
  /** A plain line on how to read it. */
  subtitle?: ReactNode;
  /** The graphic. While `loading`, its skeleton (see ChartSkeleton). */
  children?: ReactNode;
  /** The same data as a table. When given, a toggle switches the body to it: "View as table", then "View as chart" while the table is open. */
  table?: ReactNode;
  /** What was measured, in which unit, on which date, from which source. */
  source?: ReactNode;
  /** How the title is set; the nearest `FigureTitleStyleProvider` decides when it is not given. */
  titleStyle?: FigureTitleStyle;
  /** Heading level of the title; 2 on a page with no h2 above it, 3 under a section heading. */
  headingLevel?: 2 | 3;
  /** There is no finding yet: the title and subtitle show as flat bars above the skeleton in `children`. */
  loading?: boolean;
  /** A figure the chart specification marks wide (event field, heatmap, the break). The plate is 45rem, the figure measure, so it is the same width as every other figure; the mark stays for the charts that draw differently when wide. */
  wide?: boolean;
  /** An EmptyState or ErrorState. It replaces the title, the body and the source note: a state says things once. */
  state?: ReactElement<{ title: string }>;
};

/**
 * A titled graphic: the finding as the title, how to read it, the body, a table alternative and the source note.
 * Loading, empty and error states keep the figure's frame but never repeat a title above themselves.
 */
export function Figure({ title, label, subtitle, children, table, source, headingLevel = 2, titleStyle, loading = false, wide = false, state }: FigureProps) {
  const inherited = useContext(TitleStyle);
  const caption = (titleStyle ?? inherited) === "caption";
  const titleId = useId();
  const [showTable, setShowTable] = useState(false);
  const Heading = headingLevel === 2 ? "h2" : "h3";
  // One figure measure (the 45rem plate) for the chart, its states and its table view, starting on the plate's left edge.
  const frame = wide ? undefined : "max-w-chart";

  if (state) return (
      <figure aria-label={state.props.title} className={frame}>
        {state}
      </figure>
    );

  if (loading) {
    return (
      <figure aria-busy="true" className={frame}>
        <div aria-hidden className={caption ? "max-w-measure text-17" : "max-w-measure font-serif text-24"}>
          <span className="skeleton-bar w-3/4">&nbsp;</span>
        </div>
        <p aria-hidden className="mt-2 max-w-measure-15 text-15">
          <span className="skeleton-bar w-1/2">&nbsp;</span>
        </p>
        <div className="mt-6">{children}</div>
      </figure>
    );
  }

  return (
    <figure {...(title === undefined ? { "aria-label": label } : { "aria-labelledby": titleId })} className={frame}>
      {title === undefined ? null : (
        <Heading id={titleId} className={caption ? "max-w-measure figure-caption font-sans text-17 font-medium text-ink text-balance" : "max-w-measure font-serif text-24 font-normal text-balance"}>
          {bind(title)}
        </Heading>
      )}
      {subtitle ? <p className="mt-2 max-w-measure-15 text-15 text-pretty text-ink-2">{bind(subtitle)}</p> : null}
      <div className={title === undefined && !subtitle ? undefined : caption ? "mt-4" : "mt-6"}>{showTable && table ? table : children}</div>
      {table ? (
        <div className="mt-4">
          <Button
            onClick={() => {
              setShowTable((v) => !v);
            }}
          >
            {showTable ? "View as chart" : "View as table"}
          </Button>
        </div>
      ) : null}
      {source ? <figcaption className="mt-4 max-w-measure-13 text-13 text-pretty text-ink-2">{bind(source)}</figcaption> : null}
    </figure>
  );
}
