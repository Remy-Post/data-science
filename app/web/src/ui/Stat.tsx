import type { ReactNode } from "react";
import { cx } from "../lib/cx";
import { Mark, type MarkKind } from "./Mark";

type StatProps = {
  /** The figure, already formatted (see lib/format). */
  value: string;
  /** The unit, set small after the figure. A percent sign is part of the figure: no gap, same size. */
  unit?: string;
  /** What the figure is. */
  label: ReactNode;
  /** The entity's mark in front of the label, when the figure belongs to one. */
  mark?: MarkKind;
  size?: "lg" | "md";
};

/** A large serif figure with its unit and label. No icon tile, no card. */
export function Stat({ value, unit, label, mark, size = "lg" }: StatProps) {
  return (
    <dl className="flex flex-col">
      <dt className="order-2 mt-2 flex items-center gap-2 text-13 text-ink-2">
        {mark ? <Mark kind={mark} /> : null}
        <span className="text-balance">{label}</span>
      </dt>
      <dd className={cx("order-1 font-serif font-normal pnum", size === "lg" ? "text-44 md:text-64 xl:text-76" : "text-32 md:text-44")}>
        {value}
        {unit === "%" ? "%" : unit ? <span className="ml-2 font-sans text-17 font-medium text-ink-2">{unit}</span> : null}
      </dd>
    </dl>
  );
}
