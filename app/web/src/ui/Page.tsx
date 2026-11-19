import { useEffect, type ReactNode } from "react";
import { cx } from "../lib/cx";

type PageProps = {
  /** The page's h1. Words, or a ticker set in the mono face. */
  title: ReactNode;
  /** The browser tab title when `title` is not plain text. */
  documentTitle?: string;
  /** One plain sentence under the title: what this page is and what it shows. */
  lead?: ReactNode;
  /**
   * Every title is 2rem on a phone (a company's longest word, "Pharmaceuticals,", and the story's question both need it at 320px) and 2.75rem from
   * 768px, always larger than a section title; `story` and `name` only name the page that uses it.
   * `story` also starts the title block 2rem under the top bar, so the picture below it reaches the first screen.
   * `display` is the larger opening (2rem on a phone, up to 4.75rem on a wide screen).
   */
  size?: "page" | "display" | "name" | "story";
  children?: ReactNode;
};

export const SITE_NAME = "Earnings";

/**
 * The page frame: `<main>` on the one page grid (a plate 45rem wide, centred, sharing its two edges with the nav and
 * footer), the h1 and one plain lead sentence. No rule under the title (DESIGN.md 1a): space separates the title block
 * from the content (1rem here, then the 2rem top margin of the first plate: 3rem in all).
 */
export function Page({ title, documentTitle, lead, size = "page", children }: PageProps) {
  const text = documentTitle ?? (typeof title === "string" ? title : undefined);
  useEffect(() => {
    if (text) document.title = `${text} – ${SITE_NAME}`;
  }, [text]);

  return (
    <main id="main" tabIndex={-1} className="gutters flex-1 outline-none">
      <div className={cx("frame page-body", size === "story" && "page-body-story")}>
        <header className="pb-4">
          <h1 className={cx("font-serif font-normal text-balance", size === "display" ? "text-32 md:text-44 lg:text-64 xl:text-76" : "text-32 md:text-44")}>
            {title}
          </h1>
          {lead ? <p className="lede">{lead}</p> : null}
        </header>
        {children}
      </div>
    </main>
  );
}
