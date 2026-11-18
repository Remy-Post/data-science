import { useId, type ReactNode } from "react";
import { Link } from "react-router";
import { TextSkeleton } from "./TextSkeleton";
import { useNear } from "./useNear";
import { chapterLabel, type ChapterId } from "./chapters";

/**
 * A chapter: a plain noun-phrase title, one sentence that states its finding, the figures, at most three short paragraphs and a
 * link to the page that holds the detail. Chapters are plain sections in document order; nothing is pinned or moved. The section
 * says when it is near the screen (`near`), and only then do the figures and the payloads behind its sentences load.
 */
export function Chapter({ id, children }: { id: Exclude<ChapterId, "verdict">; children: (near: boolean) => ReactNode }) {
  const [ref, near] = useNear<HTMLElement>();
  const heading = useId();
  return (
    <section id={id} ref={ref} aria-labelledby={heading} className="chapter">
      <h2 id={heading} className="max-w-measure font-serif text-32 font-normal text-balance">
        {chapterLabel(id)}
      </h2>
      {children(near)}
    </section>
  );
}

/**
 * The sentence that states a chapter's finding. While its payload is out it holds a flat bar the shape of a sentence of the usual length;
 * once it has failed or has nothing to say, it is not there (the figure below says what failed). `text` undefined means still loading.
 */
export function Finding({ text, like, label }: { text: string | null | undefined; like: string; label: string }) {
  if (text === null) return null;
  return (
    <p className="chapter-finding">{text ?? <TextSkeleton like={like} label={label} />}</p>
  );
}

/** The link to the page that holds a chapter's detail, set apart under the chapter's text. */
export function Detail({ to, children }: { to: string; children: ReactNode }) {
  return (
    <p className="mt-6 max-w-measure">
      <Link to={to}>{children}</Link>
    </p>
  );
}
