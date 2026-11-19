import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TimeSplit } from "./TimeSplit";
import { FIXTURES } from "./fixtures";

vi.mock("./useChartWidth", () => ({ useChartWidth: () => [{ current: null }, 300, (h: number) => ({ width: 300, height: h, viewBox: `0 0 300 ${h}`, "data-chart": "" })] }));

const read = (text: string | null): string => (text ?? "").replaceAll(" ", " ");

describe("TimeSplit", () => {
  it("titles the figure with how the history splits by time, and says nothing about what models learn from", () => {
    render(<TimeSplit events={FIXTURES.events} />);
    expect(read(screen.getByRole("heading").textContent)).toBe("The history splits by time: 5,129 reports before 2022, 752 in 2022 and 2023, and 1,137 from 2024 on, held back.");
  });

  it("notes the reports that are neither fitted nor scored, with the counts the models use, when they are given", () => {
    const { container } = render(<TimeSplit events={FIXTURES.events} fitted={{ train: 4762, val: 735 }} />);
    expect(read(container.textContent)).toContain("Reports without enough earlier history are not fitted or scored, which leaves 4,762 to learn from and 735 to compare on.");
  });

  it("has no such note without the counts", () => {
    const { container } = render(<TimeSplit events={FIXTURES.events} />);
    expect(container.textContent).not.toContain("not fitted or scored");
  });
});
