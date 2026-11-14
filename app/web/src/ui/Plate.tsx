import type { ComponentProps } from "react";
import { cx } from "../lib/cx";

/** A graphic or table that breaks out of the reading column to the wide width (72rem, no radius). A `className` replaces the default `mt-8` top margin. */
export function Plate({ className, ...rest }: ComponentProps<"section">) {
  return <section className={cx("plate", className ?? "mt-8")} {...rest} />;
}
