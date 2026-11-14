import type { ReactNode } from "react";
import { Button } from "./Button";

type ErrorStateProps = {
  /** What failed, as a sentence: "Could not load the ledger." In a Figure it replaces the figure's title. */
  title: string;
  /** What the reader can do, or what is known. */
  children?: ReactNode;
  /** Shows a "Try again" button. */
  onRetry?: () => void;
  className?: string;
};

/** A region that failed to load. The alert colour always comes with words. No rule or padding of its own. */
export function ErrorState({ title, children, onRetry, className }: ErrorStateProps) {
  return (
    <div role="alert" className={className}>
      <p className="max-w-measure font-serif text-24 text-balance text-alert">{title}</p>
      {children ? <p className="mt-2 max-w-measure text-pretty text-ink-2">{children}</p> : null}
      {onRetry ? (
        <div className="mt-6">
          <Button onClick={onRetry}>Try again</Button>
        </div>
      ) : null}
    </div>
  );
}
