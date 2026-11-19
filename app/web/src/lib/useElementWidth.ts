import { useCallback, useState } from "react";

/**
 * The width of an element in CSS pixels, kept current by a ResizeObserver. Charts draw at this width. The returned ref is a
 * callback ref: it measures and observes whichever element it is given, so an element that is unmounted and mounted again (a chart that
 * gives way to its table view and comes back) is measured again, not left at a width of 0.
 */
export function useElementWidth<T extends HTMLElement>(): readonly [React.RefCallback<T>, number] {
  const [width, setWidth] = useState(0);
  const ref = useCallback((el: T | null) => {
    if (!el) return undefined;
    // Measured at once, as the element is attached (a callback ref runs before the first paint): the chart is drawn at its width on the
    // first frame, not at width 0 for one frame and then again, which would move what is below it.
    const first = Math.round(el.getBoundingClientRect().width);
    if (first > 0) setWidth(first);
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setWidth(Math.round(w));
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);
  return [ref, width] as const;
}
