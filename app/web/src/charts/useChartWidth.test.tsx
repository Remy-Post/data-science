import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPageScale } from "../lib/pageScale";
import { useChartWidth, type ChartFrame } from "./useChartWidth";

// The probe writes what the hook returns onto its element, to be read back.
function Probe() {
  const [ref, width, frame] = useChartWidth();
  return <div ref={ref} data-testid="probe" data-width={width} data-frame={JSON.stringify(frame(100))} />;
}

function renderAt(measured: number): { width: number; frame: ChartFrame } {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: measured, height: 0, x: 0, y: 0, top: 0, left: 0, right: measured, bottom: 0, toJSON: () => ({}) });
  const el = render(<Probe />).getByTestId("probe");
  return { width: Number(el.dataset["width"]), frame: JSON.parse(el.dataset["frame"] ?? "null") as ChartFrame };
}

describe("the chart frame at the page scale", () => {
  afterEach(() => {
    document.documentElement.style.fontSize = "";
  });

  it("reads the page scale from the root font size", () => {
    document.documentElement.style.fontSize = "24px";
    expect(readPageScale()).toBe(1.5);
    document.documentElement.style.fontSize = "16px";
    expect(readPageScale()).toBe(1);
  });

  it("draws at its box with no scaling at scale 1", () => {
    document.documentElement.style.fontSize = "16px";
    const { width, frame } = renderAt(720);
    expect(width).toBe(720);
    expect(frame).toEqual({ width: 720, height: 100, viewBox: "0 0 720 100", "data-chart": "" });
  });

  it("lays out in base px and scales up through the viewBox on a large screen", () => {
    // A 3840 x 2160 screen: the root is 24px, the plate 1080px wide; the chart lays out at 720 and is drawn 1.5 times larger.
    document.documentElement.style.fontSize = "24px";
    const { width, frame } = renderAt(1080);
    expect(width).toBe(720);
    expect(frame).toEqual({ width: 1080, height: 150, viewBox: "0 0 720 100", "data-chart": "" });
  });
});
