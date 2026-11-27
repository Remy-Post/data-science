import { useEffect, useState } from "react";

/**
 * The chapter the reader is in: the last of `ids` (in page order) whose top has passed a line 30% of the way down the screen, the
 * first one before any has, and the last one once the page is scrolled to its end (the last chapter may be too short to reach the
 * line). It only reads the page; nothing is scrolled or pinned by it.
 */
export function chapterAt(tops: readonly number[], viewportHeight: number, atEnd: boolean): number {
  if (tops.length === 0) return -1;
  if (atEnd) return tops.length - 1;
  let current = 0;
  tops.forEach((top, i) => {
    if (top <= viewportHeight * 0.3) current = i;
  });
  return current;
}

export function useCurrentChapter(ids: readonly string[]): string {
  const [current, setCurrent] = useState(ids[0] ?? "");
  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      const tops = ids.map((id) => document.getElementById(id)?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY);
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      setCurrent(ids[chapterAt(tops, window.innerHeight, atEnd)] ?? "");
    };
    const onScroll = () => {
      if (frame === 0) frame = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [ids]);
  return current;
}
