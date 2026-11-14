import type { ReactNode } from "react";
import { cx } from "../lib/cx";

/** Running text in the reading column (a `className` replaces the default `mt-8` top margin): paragraphs, h2 and h3, lists, links, inline code (styles in components.css). */
export function Prose({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("prose", className ?? "mt-8")}>{children}</div>;
}
