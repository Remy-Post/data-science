import type { ComponentProps } from "react";
import { cx } from "../lib/cx";

type ButtonProps = ComponentProps<"button"> & {
  /** `outline` is the default control; `quiet` has no border until pressed. */
  variant?: "outline" | "quiet";
};

/** A 44 px control with a hairline border. Pressed state is `aria-pressed`; disabled is stated by colour, not opacity. */
export function Button({ variant = "outline", className, type = "button", ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        "inline-flex min-h-touch cursor-pointer items-center justify-center rounded-control border px-4 text-15 font-medium transition-colors",
        variant === "outline" ? "border-hair-strong" : "border-transparent",
        "hover:bg-surface active:bg-hair aria-pressed:border-ink aria-pressed:bg-surface",
        "disabled:cursor-not-allowed disabled:border-hair disabled:bg-transparent disabled:text-ink-3",
        className,
      )}
      {...rest}
    />
  );
}
