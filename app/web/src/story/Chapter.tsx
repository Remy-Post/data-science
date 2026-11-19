import { useId, type ReactNode } from "react";
import { Link } from "react-router";
import { nbsp } from "../lib/format";
import { chapterLabel, type ChapterId } from "./chapters";
import { ChapterNear } from "./useChapterData";
import { TextSkeleton } from "./TextSkeleton";
import { useNear } from "./useNear";

/**
 * A chapter: a plain noun-phrase title, then its body: one sentence that states its finding, the figures, at most three short paragraphs and
 * a link to the page that holds the detail. The words are in the page from its first render (headings, prose and links, so find-in-page,
 * the keyboard, print and a screen reader meet them all in order); what loads as the reader comes near is the payloads behind the
 * chapter's computed sentences and its figures. Nothing is pinned or moved.
 */
export function Chapter({ id, children }: { id: Exclude<ChapterId, "verdict">; children: ReactNode }) {
  const [ref, near] = useNear<HTMLElement>();
  const heading = useId();
  return (
    <section id={id} ref={ref} aria-labelledby={heading} className={`chapter chapter-${id}`}>
      <h2 id={heading} tabIndex={-1} className="max-w-measure font-serif text-32 font-normal text-balance outline-none">
        {chapterLabel(id)}
      </h2>
      <ChapterNear.Provider value={near}>{children}</ChapterNear.Provider>
    </section>
  );
}

/**
 * The sentence that states a chapter's finding. While its payload is out it holds a flat bar the shape of a sentence of the usual length (hidden
 * from assistive technology: a sentence arriving is not news); once it has failed or has nothing to say, there is no sentence (the figure below says
 * what failed, and none is made up) but the room it held stays, empty and hidden, so the chapter does not pull up when the failure arrives.
 * `text` undefined means still loading.
 */
export function Finding({ text, like }: { text: string | null | undefined; like: string }) {
  if (text === null) return <p aria-hidden className="chapter-finding-held invisible select-none">{like}</p>;
  return <p className="chapter-finding">{text === undefined ? <TextSkeleton like={like} /> : nbsp(text)}</p>;
}

/** The link to the page that holds a chapter's detail, set apart under the chapter's text. */
export function Detail({ to, children }: { to: string; children: ReactNode }) {
  // The last three words of the link never come apart ("source by source" is not left with "by source" alone on a line).
  const label = typeof children === "string" ? children.replace(/ (\S+) (\S+) (\S+)$/, `\u00a0$1\u00a0$2\u00a0$3`) : children;
  return (
    <p className="mt-6 max-w-measure">
      <Link to={to}>{label}</Link>
    </p>
  );
}
