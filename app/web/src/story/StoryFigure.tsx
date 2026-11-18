import { Component, Suspense, use, useState, type ComponentType, type ReactNode } from "react";
import { ErrorState, Figure } from "../ui";
import { FIGURES } from "./figures";
import { useNear } from "./useNear";

/** The figures of the story. `wide` ones use the whole column; the others are held to the figure measure (45rem). */
export type FigureKind = "break" | "gap" | "events" | "heat" | "split" | "baseline" | "tech" | "score" | "running";
const WIDE: ReadonlySet<FigureKind> = new Set(["break", "events", "heat"]);

/**
 * A figure's code, asked for once per figure and attempt: a failed import is remembered by its promise, so a retry asks again under a
 * new key.
 */
const asked = new Map<string, Promise<{ default: ComponentType }>>();
function code(kind: FigureKind, attempt: number): Promise<{ default: ComponentType }> {
  const key = `${kind}:${attempt}`;
  let promise = asked.get(key);
  if (!promise) {
    promise = FIGURES[kind]();
    asked.set(key, promise);
  }
  return promise;
}

/** The figure itself: waits for its code (the Suspense above shows the placeholder meanwhile) and draws it. A failed import throws to the boundary. */
function Loaded({ kind, attempt }: { kind: FigureKind; attempt: number }) {
  const { default: Figure } = use(code(kind, attempt));
  return <Figure />;
}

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

/** A figure whose code failed to load (a dropped connection) is an error state with a way to try again, not a blank space, and never takes the page down with it. */
class Boundary extends Component<{ kind: FigureKind; onRetry: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <Figure
        wide={WIDE.has(this.props.kind)}
        state={
          <ErrorState
            title="Could not load this figure."
            onRetry={() => {
              this.setState({ failed: false });
              this.props.onRetry();
            }}
          >
            The page is fine; this one graphic did not arrive.
          </ErrorState>
        }
      />
    );
  }
}

/**
 * One figure of the story. Its code is a chunk of its own, fetched when the figure comes within a screen of the viewport (or at once
 * for `eager`, the opening). The box has the height of the finished figure at every width (story.css), so neither the placeholder
 * nor the figure moves what is around it.
 */
export function StoryFigure({ kind, eager = false }: { kind: FigureKind; eager?: boolean }) {
  const [ref, near] = useNear<HTMLDivElement>();
  const [attempt, setAttempt] = useState(0);
  return (
    <div ref={ref} className={`story-fig story-fig-${kind}`} data-figure={kind}>
      {eager || near ? (
        <Boundary
          kind={kind}
          onRetry={() => {
            setAttempt((n) => n + 1);
          }}
        >
          <Suspense fallback={<Placeholder kind={kind} />}>
            <Loaded kind={kind} attempt={attempt} />
          </Suspense>
        </Boundary>
      ) : (
        <Placeholder kind={kind} />
      )}
    </div>
  );
}
