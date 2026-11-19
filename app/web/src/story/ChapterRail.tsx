import { CHAPTERS, CHAPTER_IDS } from "./chapters";
import { useCurrentChapter } from "./useCurrentChapter";

/**
 * The chapter list: real anchor links to each chapter, the current one marked with `aria-current` and the same underline the top
 * bar uses. Sticky at the side from 1024px and hidden below (a phone has the page itself). It does not scroll or pin the page.
 */
export function ChapterRail() {
  const current = useCurrentChapter(CHAPTER_IDS);
  return (
    <nav aria-label="Chapters" className="chapter-rail">
      <ol>
        {CHAPTERS.map((c) => (
          <li key={c.id}>
            <a
              href={`#${c.id}`}
              aria-current={current === c.id ? "location" : undefined}
              className="inline-flex min-h-touch min-w-touch items-center text-15 text-ink-2 no-underline hover:text-ink aria-[current=location]:font-medium aria-[current=location]:text-ink aria-[current=location]:underline aria-[current=location]:decoration-ink aria-[current=location]:decoration-2 aria-[current=location]:underline-offset-8"
            >
              {c.label}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
