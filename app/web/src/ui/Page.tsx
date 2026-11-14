import { useEffect, type ReactNode } from "react";
import { cx } from "../lib/cx";

type PageProps = {
  /** The page's h1. Words, or a ticker set in the mono face. */
  title: ReactNode;
  /** The browser tab title when `title` is not plain text. */
  documentTitle?: string;
  /** One plain sentence under the title: what this page is and what it shows. */
  lead?: ReactNode;
  /** `display` is for the story's opening; working pages use `page`. */
  size?: "page" | "display";
  /** Working pages (ledgers, tables): the title lines up with the wide plates instead of the reading column. */
  wide?: boolean;
  children?: ReactNode;
};

export const SITE_NAME = "Earnings";

/** The page frame: `<main>`, one reading column, plates that break out to the wide width. */
export function Page({ title, documentTitle, lead, size = "page", wide = false, children }: PageProps) {
  const text = documentTitle ?? (typeof title === "string" ? title : undefined);
  useEffect(() => {
    if (text) document.title = `${text} – ${SITE_NAME}`;
  }, [text]);

  return (
    <main id="main" tabIndex={-1} className="page gutters flex-1 outline-none">
      <header className={wide ? "plate" : undefined}>
        <h1
          className={cx(
            "font-serif font-normal text-balance",
            size === "display" ? "text-44 md:text-64 xl:text-76" : "text-32 md:text-44",
          )}
        >
          {title}
        </h1>
        {lead ? <p className="mt-6 max-w-column font-serif text-20 text-balance text-ink-2 md:text-24">{lead}</p> : null}
      </header>
      {children}
    </main>
  );
}
