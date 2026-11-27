import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_MS, SLOP, usePick } from "./usePick";

/** Five rows of 36px; the picked row's number is printed. */
function Probe() {
  const { index, bind } = usePick({ count: 5, locate: (_x, y) => (y >= 0 && y < 180 ? Math.floor(y / 36) : null) });
  return (
    <>
      <svg data-testid="chart" width="100" height="180" {...bind} />
      <output data-testid="picked">{index ?? "none"}</output>
    </>
  );
}

const picked = () => screen.getByTestId("picked").textContent;
const chart = () => screen.getByTestId("chart");

describe("usePick with a mouse", () => {
  it("picks the row under a click", () => {
    render(<Probe />);
    fireEvent.pointerDown(chart(), { pointerType: "mouse", clientX: 10, clientY: 80 });
    expect(picked()).toBe("2");
  });
  it("scrubs while the button is held, and stops when it is released", () => {
    render(<Probe />);
    fireEvent.pointerDown(chart(), { pointerType: "mouse", clientX: 10, clientY: 10 });
    fireEvent.pointerMove(chart(), { pointerType: "mouse", clientX: 10, clientY: 150 });
    expect(picked()).toBe("4");
    fireEvent.pointerUp(chart(), { pointerType: "mouse", clientX: 10, clientY: 150 });
    fireEvent.pointerMove(chart(), { pointerType: "mouse", clientX: 10, clientY: 10 });
    expect(picked()).toBe("4");
  });
  it("does not depend on hover: a move with no press picks nothing", () => {
    render(<Probe />);
    fireEvent.pointerMove(chart(), { pointerType: "mouse", clientX: 10, clientY: 80 });
    expect(picked()).toBe("none");
  });
  it("keeps the current pick when the pointer is outside every row", () => {
    render(<Probe />);
    fireEvent.pointerDown(chart(), { pointerType: "mouse", clientX: 10, clientY: 40 });
    fireEvent.pointerMove(chart(), { pointerType: "mouse", clientX: 10, clientY: 400 });
    expect(picked()).toBe("1");
  });
});

describe("usePick with a finger", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("picks after a press and hold, then scrubs as the finger slides", () => {
    render(<Probe />);
    fireEvent.pointerDown(chart(), { pointerType: "touch", clientX: 10, clientY: 40 });
    expect(picked()).toBe("none");
    act(() => {
      vi.advanceTimersByTime(HOLD_MS + 1);
    });
    expect(picked()).toBe("1");
    fireEvent.pointerMove(chart(), { pointerType: "touch", clientX: 10, clientY: 120 });
    expect(picked()).toBe("3");
  });
  it("treats a quick swipe as a scroll: nothing is picked", () => {
    render(<Probe />);
    fireEvent.pointerDown(chart(), { pointerType: "touch", clientX: 10, clientY: 40 });
    fireEvent.pointerMove(chart(), { pointerType: "touch", clientX: 10, clientY: 40 + SLOP + 4 });
    act(() => {
      vi.advanceTimersByTime(HOLD_MS * 3);
    });
    fireEvent.pointerUp(chart(), { pointerType: "touch", clientX: 10, clientY: 60 });
    expect(picked()).toBe("none");
  });
  it("picks on a tap (a quick touch that does not move)", () => {
    render(<Probe />);
    fireEvent.pointerDown(chart(), { pointerType: "touch", clientX: 10, clientY: 100 });
    fireEvent.pointerUp(chart(), { pointerType: "touch", clientX: 10, clientY: 100 });
    expect(picked()).toBe("2");
  });
  it("stops the page scrolling once a hold has started scrubbing, and not before", () => {
    render(<Probe />);
    const move = () => {
      const event = new Event("touchmove", { bubbles: true, cancelable: true });
      chart().dispatchEvent(event);
      return event.defaultPrevented;
    };
    fireEvent.pointerDown(chart(), { pointerType: "touch", clientX: 10, clientY: 40 });
    expect(move()).toBe(false);
    act(() => {
      vi.advanceTimersByTime(HOLD_MS + 1);
    });
    expect(move()).toBe(true);
    fireEvent.pointerUp(chart(), { pointerType: "touch", clientX: 10, clientY: 40 });
    expect(move()).toBe(false);
  });
});

describe("usePick from the keyboard", () => {
  it("is focusable, and moves with the arrow keys, Home, End and Escape", async () => {
    const user = userEvent.setup();
    render(<Probe />);
    expect(chart()).toHaveAttribute("tabindex", "0");
    chart().focus();
    await user.keyboard("{ArrowDown}");
    expect(picked()).toBe("0");
    await user.keyboard("{ArrowDown}{ArrowRight}");
    expect(picked()).toBe("2");
    await user.keyboard("{ArrowUp}{ArrowLeft}");
    expect(picked()).toBe("0");
    await user.keyboard("{ArrowUp}");
    expect(picked()).toBe("0");
    await user.keyboard("{End}");
    expect(picked()).toBe("4");
    await user.keyboard("{ArrowDown}");
    expect(picked()).toBe("4");
    await user.keyboard("{Home}");
    expect(picked()).toBe("0");
    await user.keyboard("{Escape}");
    expect(picked()).toBe("none");
  });
  it("starts from the last row on ArrowUp when nothing is picked", async () => {
    const user = userEvent.setup();
    render(<Probe />);
    chart().focus();
    await user.keyboard("{ArrowUp}");
    expect(picked()).toBe("4");
  });
});
