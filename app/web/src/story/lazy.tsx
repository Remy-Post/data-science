import { Component, Suspense, use, useState, type ComponentType, type ReactNode } from "react";

/**
 * Code that loads when its place on the page is near: a chunk asked for once per name and attempt (a failed import is remembered by
 * its promise, so a retry asks again under a new key), drawn by `Loaded` once it is in.
 */
type Loader = () => Promise<{ default: ComponentType }>;
const asked = new Map<string, Promise<{ default: ComponentType }>>();
function code(name: string, attempt: number, load: Loader): Promise<{ default: ComponentType }> {
  const key = `${name}:${attempt}`;
  let promise = asked.get(key);
  if (!promise) {
    promise = load();
    asked.set(key, promise);
  }
  return promise;
}

/** Forget every chunk asked for (a test starts each case from a page that has loaded nothing). */
export function forgetLoaded(): void {
  asked.clear();
}

function Loaded({ name, attempt, load }: { name: string; attempt: number; load: Loader }) {
  const { default: Part } = use(code(name, attempt, load));
  return <Part />;
}

/** A chunk that failed to load (a dropped connection) is an error state with a way to try again, not a blank space, and never takes the page down with it. */
class Boundary extends Component<{ failed: (retry: () => void) => ReactNode; onRetry: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return this.props.failed(() => {
      this.setState({ failed: false });
      this.props.onRetry();
    });
  }
}

/**
 * A part of the page whose code loads on its own: `placeholder` while it loads, `failed` (given a way to try again) if it cannot.
 * `name` identifies the chunk. `onRetry` runs when the reader asks to try again (the button that asked is gone by then: the caller moves focus).
 */
export function LazyPart({ name, load, placeholder, failed, onRetry }: { name: string; load: Loader; placeholder: ReactNode; failed: (retry: () => void) => ReactNode; onRetry?: () => void }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <Boundary
      failed={failed}
      onRetry={() => {
        setAttempt((n) => n + 1);
        onRetry?.();
      }}
    >
      <Suspense fallback={placeholder}>
        <Loaded name={name} attempt={attempt} load={load} />
      </Suspense>
    </Boundary>
  );
}
