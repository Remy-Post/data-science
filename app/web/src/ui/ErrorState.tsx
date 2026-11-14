import type { ReactNode } from "react";
import { cx } from "../lib/cx";
import { Button } from "./Button";

type ErrorStateProps = {
  /** What failed, as a sentence: "Could not load the ledger." */
  title: string;
  /** What the reader can do, or what is known. */
  children?: ReactNode;
  /** Shows a "Try again" button. */
  onRetry?: () => void;
  className?: string;
};

/** A region that failed to load. The alert colour always comes with words. */
export function ErrorState({ title, children, onRetry, className }: ErrorStateProps) {
  return (
    <div role="alert" className={cx("border-t border-hair py-8", className)}>
      <p className="font-serif text-24 text-alert">{title}</p>
      {children ? <p className="mt-2 max-w-measure text-ink-2">{children}</p> : null}
      {onRetry ? (
        <div className="mt-6">
          <Button onClick={onRetry}>Try again</Button>
        </div>
      ) : null}
    </div>
  );
}
