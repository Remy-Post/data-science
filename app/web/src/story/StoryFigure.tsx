import { useCallback, useState } from "react";
import { ErrorState, Figure, FigureTitleStyleProvider } from "../ui";
import { useLoadAll } from "./LoadAll";
import { FIGURES } from "./figures";
import { LazyPart } from "./lazy";
import { useNear } from "./useNear";

/** The figures of the story. `wide` ones use the whole column; the others are held to the figure measure (45rem). */
export type FigureKind = "break" | "gap" | "events" | "heat" | "split" | "baseline" | "tech" | "score" | "running";
const WIDE: ReadonlySet<FigureKind> = new Set(["break", "events", "heat"]);

/** The place a figure holds while its code loads: its frame, flat bars for its title and a block, on the height the finished figure will have. */
function Placeholder({ kind }: { kind: FigureKind }) {
  return (
    <Figure loading wide={WIDE.has(kind)}>
      <div role="status">
        <span className="sr-only">Loading the figure</span>
        <div aria-hidden className="h-28 w-full border-y border-hair bg-surface" />
      </div>
    </Figure>
  );
}

/**
 * One figure of the story. Its code is a chunk of its own, fetched when the figure comes near the viewport, at once for `eager` (the opening),
 * and for every figure when the keyboard or print asks for the whole page (LoadAll). The box has the height of the finished figure (story.css), so neither the placeholder nor the figure
 * moves what is around it.
 */
export function StoryFigure({ kind, eager = false }: { kind: FigureKind; eager?: boolean }) {
  const [nearRef, near] = useNear<HTMLDivElement>();
  const all = useLoadAll();
  // The box itself can take focus (not by Tab): when "Try again" is pressed the button is replaced, and focus goes to the figure's place, not to the page.
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const ref = useCallback(
    (el: HTMLDivElement | null) => {
      nearRef(el);
      setBox(el);
    },
    [nearRef],
  );
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={`story-fig story-fig-${kind} outline-none`}
      data-figure={kind}
    >
      <FigureTitleStyleProvider value="caption">
      {eager || near || all ? (
        <LazyPart
          name={`figure:${kind}`}
          load={FIGURES[kind]}
          placeholder={<Placeholder kind={kind} />}
          onRetry={() => {
            box?.focus({ preventScroll: true });
          }}
          failed={(retry) => (
            <Figure wide={WIDE.has(kind)} state={<ErrorState title="Could not load this figure." onRetry={retry}>The page is fine; this one graphic did not arrive.</ErrorState>} />
          )}
        />
      ) : (
        <Placeholder kind={kind} />
      )}
      </FigureTitleStyleProvider>
    </div>
  );
}
