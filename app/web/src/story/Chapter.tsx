import { useId } from "react";
import { Link } from "react-router";
import { ErrorState, Skeleton } from "../ui";
import { chapterLabel, type ChapterId } from "./chapters";
import { LazyPart } from "./lazy";
import { TextSkeleton } from "./TextSkeleton";
import { useNear } from "./useNear";
import type { ComponentType, ReactNode } from "react";

/**
 * A chapter: a plain noun-phrase title, then its body, which is a chunk of its own: one sentence that states its finding, the figures,
 * at most three short paragraphs and a link to the page that holds the detail. Chapters are plain sections in document order; nothing
 * is pinned or moved. The body's code (and the payloads behind its sentences) loads when the section is within a screen of the viewport.
 */
export function Chapter({ id, load }: { id: Exclude<ChapterId, "verdict">; load: () => Promise<{ default: ComponentType }> }) {
  const [ref, near] = useNear<HTMLElement>();
  const heading = useId();
  const placeholder = (
    <div className="chapter-body">
      <Skeleton lines={3} label="Loading the chapter" className="max-w-measure" />
    </div>
  );
  return (
    <section id={id} ref={ref} aria-labelledby={heading} className={`chapter chapter-${id}`}>
      <h2 id={heading} className="max-w-measure font-serif text-32 font-normal text-balance">
        {chapterLabel(id)}
      </h2>
      {near ? (
        <LazyPart
          name={`chapter:${id}`}
          load={load}
          placeholder={placeholder}
          failed={(retry) => (
            <ErrorState className="chapter-body" title="Could not load this chapter." onRetry={retry}>
              The rest of the page is fine.
            </ErrorState>
          )}
        />
      ) : (
        placeholder
      )}
    </section>
  );
}

/**
 * The sentence that states a chapter's finding. While its payload is out it holds a flat bar the shape of a sentence of the usual length;
 * once it has failed or has nothing to say, it is not there (the figure below says what failed). `text` undefined means still loading.
 */
export function Finding({ text, like, label }: { text: string | null | undefined; like: string; label: string }) {
  if (text === null) return null;
  return <p className="chapter-finding">{text ?? <TextSkeleton like={like} label={label} />}</p>;
}

/** The link to the page that holds a chapter's detail, set apart under the chapter's text. */
export function Detail({ to, children }: { to: string; children: ReactNode }) {
  return (
    <p className="mt-6 max-w-measure">
      <Link to={to}>{children}</Link>
    </p>
  );
}
