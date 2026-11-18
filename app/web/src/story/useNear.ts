import { useCallback, useState } from "react";

/**
 * Whether an element has come near the screen: within six tenths of a screen's height of it, above or below. It starts false and turns true
 * once, for good (a chart that has loaded stays). Where there is no IntersectionObserver it is true at once, so nothing waits for
 * a signal that cannot come. The returned ref is a callback ref and goes on the element to watch.
 */
export function useNear<T extends Element>(margin = "60% 0px"): readonly [React.RefCallback<T>, boolean] {
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const ref = useCallback(
    (el: T | null) => {
      if (!el || near) return undefined;
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            setNear(true);
            observer.disconnect();
          }
        },
        { rootMargin: margin },
      );
      observer.observe(el);
      return () => {
        observer.disconnect();
      };
    },
    [near, margin],
  );
  return [ref, near] as const;
}
