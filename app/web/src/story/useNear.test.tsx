import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NEAR_SHARE, nearMargin, useNear } from "./useNear";

function Probe() {
  const [ref, near] = useNear<HTMLDivElement>();
  return <div ref={ref}>{near ? "near" : "far"}</div>;
}

/** An IntersectionObserver that records the options each observer is made with. */
function watchObservers() {
  const made: { rootMargin: string | undefined; disconnected: boolean; fire: () => void }[] = [];
  class Fake {
    private readonly entry: { rootMargin: string | undefined; disconnected: boolean; fire: () => void };
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.entry = { rootMargin: options?.rootMargin, disconnected: false, fire: () => {
          callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        },
      };
      made.push(this.entry);
    }
    observe() {
      /* nothing is laid out */
    }
    unobserve() {
      /* nothing is laid out */
    }
    disconnect() {
      this.entry.disconnected = true;
    }
  }
  vi.stubGlobal("IntersectionObserver", Fake);
  return made;
}

const viewport = (height: number) => {
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useNear's margin is in pixels, from the viewport's height", () => {
  it("is 0.6 of the height, never a percentage (a percentage is a share of the width)", () => {
    expect(NEAR_SHARE).toBe(0.6);
    expect(nearMargin(844)).toBe("506px 0px");
    expect(nearMargin(900)).toBe("540px 0px");
  });

  it.each([
    [390, 844, "506px 0px"],
    [1440, 900, "540px 0px"],
  ])("creates the observer with %i by %i's margin: %s", (_width, height, margin) => {
    viewport(height);
    const made = watchObservers();
    render(<Probe />);
    expect(made).toHaveLength(1);
    expect(made[0]?.rootMargin).toBe(margin);
    expect(made[0]?.rootMargin).not.toContain("%");
    expect(Number.parseFloat(made[0]?.rootMargin ?? "")).toBeCloseTo(0.6 * height, 0);
  });

  it("makes the observer again, from the new height, when the viewport is turned over", () => {
    viewport(844);
    const made = watchObservers();
    render(<Probe />);
    act(() => {
      viewport(390);
      window.dispatchEvent(new Event("orientationchange"));
    });
    expect(made.map((o) => o.rootMargin)).toEqual(["506px 0px", "234px 0px"]);
    expect(made[0]?.disconnected).toBe(true);
    act(() => {
      viewport(1440);
      window.dispatchEvent(new Event("resize"));
    });
    expect(made.at(-1)?.rootMargin).toBe("864px 0px");
  });

  it("turns near once the element comes into the margin, and stops watching", () => {
    viewport(844);
    const made = watchObservers();
    const { container } = render(<Probe />);
    expect(container).toHaveTextContent("far");
    act(() => {
      made[0]?.fire();
    });
    expect(container).toHaveTextContent("near");
    expect(made[0]?.disconnected).toBe(true);
    // A resize after that makes no new observer: near is for good.
    const count = made.length;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(made).toHaveLength(count);
  });

  it("is near at once where there is no IntersectionObserver", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const { container } = render(<Probe />);
    expect(container).toHaveTextContent("near");
  });
});
