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
   * `story` is for the story's opening: 2rem on a phone, where 2.75rem cannot set the question without a stranded line, and 2.75rem from
   * 768px like every page, a 1.25rem lede and a tighter start under the top bar, so the picture below it reaches the first screen.
   * `name` is for a title that is a company's name: 2rem below 48rem, so its longest word ("Pharmaceuticals,") fits at 320px, then the page title size.
   * `display` is the larger opening (2rem on a phone, up to 4.75rem on a wide screen). Every other page uses `page` (2.75rem, always
   * larger than a section title).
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
          <h1 className={cx("font-serif font-normal text-balance", size === "display" ? "text-32 md:text-44 lg:text-64 xl:text-76" : size === "name" || size === "story" ? "text-32 md:text-44" : "text-44")}>
            {title}
          </h1>
          {lead ? <p className={cx("max-w-measure font-serif text-pretty", size === "story" ? "mt-4 text-20 text-ink md:text-24" : "mt-6 text-20 text-ink-2 md:text-24")}>{lead}</p> : null}
        </header>
        {children}
      </div>
    </main>
  );
}
