import { useEffect, useState } from "react";

/** How far from the screen an element counts as near: this share of the viewport's height, above or below. */
export const NEAR_SHARE = 0.6;

/**
 * The observer's margin for a viewport `height` tall, in pixels. A percentage `rootMargin` is a share of the root's width (that is what
 * the specification says, and what a phone's browser does), so on a 390 by 844 screen "60%" would be 234 px, not 506: a reader could
 * reach a chapter before its code and data arrive. It is computed from the height instead, and written in pixels.
 */
export function nearMargin(height: number): string {
  return `${Math.round(height * NEAR_SHARE)}px 0px`;
}

/**
 * Whether an element has come near the screen: within {@link NEAR_SHARE} of the viewport's height of it, above or below. It starts false
 * and turns true once, for good (a chart that has loaded stays). The observer is made again when the viewport's height changes (a
 * resize, a phone turned over). Where there is no IntersectionObserver it is true at once, so nothing waits for a signal that cannot
 * come. The returned ref is a callback ref and goes on the element to watch.
 */
export function useNear<T extends Element>(): readonly [React.RefCallback<T>, boolean] {
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const [element, setElement] = useState<T | null>(null);
  const [height, setHeight] = useState(() => (typeof window === "undefined" ? 0 : window.innerHeight));

  useEffect(() => {
    if (near) return undefined;
    const measure = () => {
      setHeight(window.innerHeight);
    };
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
    };
  }, [near]);

  useEffect(() => {
    if (!element || near) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: nearMargin(height) },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [element, near, height]);

  return [setElement, near] as const;
}
