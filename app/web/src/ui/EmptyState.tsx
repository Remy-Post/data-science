import type { ReactNode } from "react";

type EmptyStateProps = {
  /** One plain sentence: what is missing. In a Figure it replaces the figure's title. */
  title: string;
  /** Why, and what happens next. */
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
};

/** A region with nothing to show, said honestly. It has no rule or padding of its own: its container sets those. */
export function EmptyState({ title, children, action, className }: EmptyStateProps) {
  return (
    <div className={className}>
      <p className="max-w-measure font-serif text-24 text-balance">{title}</p>
      {children ? <p className="mt-2 max-w-measure text-pretty text-ink-2">{children}</p> : null}
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}
