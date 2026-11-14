import type { ComponentProps } from "react";
import { cx } from "../lib/cx";

/**
 * A graphic or table that may use the full plate (running text stays at its 34rem measure; see Prose). No
 * radius. A `className` replaces the default `mt-8` top margin.
 */
export function Plate({ className, ...rest }: ComponentProps<"section">) {
  return <section className={cx("w-full", className ?? "mt-8")} {...rest} />;
}
