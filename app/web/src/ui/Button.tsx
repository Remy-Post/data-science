import type { ComponentProps } from "react";
import { cx } from "../lib/cx";

type ButtonProps = ComponentProps<"button"> & {
  /** `outline` is the default control; `quiet` has no border until pressed. */
  variant?: "outline" | "quiet";
};

/**
 * A 44 px control with a `--control` border. Pressed is `aria-pressed`. Disabled differs from the default by
 * more than tone: no border, a filled band, a not-allowed cursor.
 */
export function Button({ variant = "outline", className, type = "button", ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        "inline-flex min-h-touch cursor-pointer items-center justify-center rounded-control border px-4 text-15 font-medium transition-colors",
        variant === "outline" ? "border-control" : "border-transparent",
        "hover:bg-surface active:bg-hair aria-pressed:border-ink aria-pressed:bg-ink/10 aria-pressed:hover:bg-ink/10",
        "disabled:cursor-not-allowed disabled:border-transparent disabled:text-ink-3",
        variant === "outline" ? "disabled:bg-surface disabled:hover:bg-surface" : "disabled:bg-transparent disabled:hover:bg-transparent",
        className,
      )}
      {...rest}
    />
  );
}
