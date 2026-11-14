import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";
import { routes } from "./router";

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

describe("routes", () => {
  it.each([
    ["/", "Can free data predict a Nasdaq-100 stock’s earnings-day move?"],
    ["/live", "Live test"],
    ["/data", "Data"],
    ["/runs", "Runs"],
  ])("%s shows its real title and says it is not built yet", async (path, title) => {
    renderAt(path);
    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByText(/not built yet/i)).toBeInTheDocument();
  });

  it("/company/:ticker upper-cases the ticker and names the tab after it", async () => {
    renderAt("/company/nvda");
    expect(await screen.findByRole("heading", { level: 1, name: "NVDA" })).toBeInTheDocument();
    expect(document.title).toBe("NVDA – Earnings");
  });

  it("rejects a ticker that cannot be one", async () => {
    renderAt("/company/12345678");
    expect(await screen.findByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
  });

  it("has a 404 for any other address, with a way back", async () => {
    renderAt("/nope/nothing");
    expect(await screen.findByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "story" })).toHaveAttribute("href", "/");
  });

  it("puts the nav, a skip link and one main landmark on every page", async () => {
    renderAt("/live");
    await screen.findByRole("heading", { level: 1, name: "Live test" });
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
    expect(within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link")).toHaveLength(4);
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("links /runs from /data but not from the main nav", async () => {
    renderAt("/data");
    await screen.findByRole("heading", { level: 1, name: "Data" });
    expect(screen.getByRole("link", { name: "Runs" })).toHaveAttribute("href", "/runs");
    expect(within(screen.getByRole("navigation", { name: "Main" })).queryByRole("link", { name: "Runs" })).not.toBeInTheDocument();
  });

  it("moves focus to the new page after a client-side navigation, not on first load", async () => {
    const user = userEvent.setup();
    renderAt("/");
    await screen.findByRole("heading", { level: 1 });
    expect(document.body).toHaveFocus();
    await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Live" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Live test" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveFocus();
  });

  it("includes the styleguide route in dev builds only", () => {
    const children = routes[0]?.children ?? [];
    expect(children.some((r) => r.path === "styleguide")).toBe(__STYLEGUIDE__);
  });
});
