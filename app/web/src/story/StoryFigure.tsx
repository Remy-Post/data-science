import { ErrorState, Figure } from "../ui";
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
 * One figure of the story. Its code is a chunk of its own, fetched when the figure comes within a screen of the viewport (or at once
 * for `eager`, the opening). The box has the height of the finished figure (story.css), so neither the placeholder nor the figure
 * moves what is around it.
 */
export function StoryFigure({ kind, eager = false }: { kind: FigureKind; eager?: boolean }) {
  const [ref, near] = useNear<HTMLDivElement>();
  return (
    <div ref={ref} className={`story-fig story-fig-${kind}`} data-figure={kind}>
      {eager || near ? (
        <LazyPart
          name={`figure:${kind}`}
          load={FIGURES[kind]}
          placeholder={<Placeholder kind={kind} />}
          failed={(retry) => (
            <Figure wide={WIDE.has(kind)} state={<ErrorState title="Could not load this figure." onRetry={retry}>The page is fine; this one graphic did not arrive.</ErrorState>} />
          )}
        />
      ) : (
        <Placeholder kind={kind} />
      )}
    </div>
  );
}
