import type { ReactNode } from "react";
import { cx } from "../lib/cx";

type EmptyStateProps = {
  /** One plain sentence: what is missing. */
  title: string;
  /** Why, and what happens next. */
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
};

/** A region with nothing to show, said honestly. */
export function EmptyState({ title, children, action, className }: EmptyStateProps) {
  return (
    <div className={cx("border-t border-hair py-8", className)}>
      <p className="font-serif text-24">{title}</p>
      {children ? <p className="mt-2 max-w-measure text-ink-2">{children}</p> : null}
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}
