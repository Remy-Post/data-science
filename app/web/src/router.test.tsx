import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider, type RouteObject } from "react-router";
import { createQueryClient } from "./api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRoutes, routes } from "./router";

afterEach(() => {
  vi.unstubAllGlobals();
});

function Boom(): never {
  throw new Error("boom");
}

function renderAtWithUnmount(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("no network in tests"))));
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function renderAt(path: string, tree: RouteObject[] = routes) {
  const router = createMemoryRouter(tree, { initialEntries: [path] });
  // The footer reads /api/v1/meta; nothing answers in a test.
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("no network in tests"))));
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("routes", () => {
  it.each([["/", "Can free data predict a Nasdaq-100 stock’s earnings-day move?"]])("%s shows its real title and says it is not built yet", async (path, title) => {
    renderAt(path);
    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByText(/not built yet/i)).toBeInTheDocument();
  });

  it.each([
    ["/live", "The live test"],
    ["/health", "Data"],
    ["/runs", "Runs"],
  ])("%s is built: it has its own title and no longer says it is not built yet", async (path, title) => {
    renderAt(path);
    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    expect(screen.queryByText(/not built yet/i)).not.toBeInTheDocument();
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
    expect(screen.getByRole("link", { name: "live test" })).toHaveAttribute("href", "/live");
    expect(screen.getByRole("link", { name: "data" })).toHaveAttribute("href", "/health");
  });

  it("puts the nav, a skip link and one main landmark on every page", async () => {
    renderAt("/live");
    await screen.findByRole("heading", { level: 1, name: "The live test" });
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
    expect(within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link")).toHaveLength(4);
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("links /runs from /data but not from the main nav", async () => {
    renderAt("/health");
    await screen.findByRole("heading", { level: 1, name: "Data" });
    expect(screen.getByRole("link", { name: "runs page" })).toHaveAttribute("href", "/runs");
    expect(within(screen.getByRole("navigation", { name: "Main" })).queryByRole("link", { name: /runs/i })).not.toBeInTheDocument();
  });

  it("moves focus to the new page after a client-side navigation, not on first load", async () => {
    const user = userEvent.setup();
    renderAt("/");
    await screen.findByRole("heading", { level: 1 });
    expect(document.body).toHaveFocus();
    await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Live" }));
    expect(await screen.findByRole("heading", { level: 1, name: "The live test" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveFocus();
  });

  it("keeps app routes out of /data, which Caddy serves the offline copy from", async () => {
    renderAt("/data");
    expect(await screen.findByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
  });

  it("puts the same footer on every page, with the data source line", async () => {
    const texts: string[] = [];
    for (const path of ["/", "/live", "/health", "/runs", "/company/NVDA", "/nowhere"]) {
      const { unmount } = renderAtWithUnmount(path);
      await screen.findByRole("heading", { level: 1 });
      expect(await screen.findByText("No data source can be reached.")).toBeInTheDocument();
      texts.push(screen.getByRole("contentinfo").textContent);
      unmount();
    }
    expect(new Set(texts).size).toBe(1);
  });

  it("shows a page that throws as an error state inside the shell, with the nav and a retry", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    renderAt("/boom", buildRoutes([{ path: "boom", element: <Boom /> }]));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again, or use the links above.");
    // A plain sentence: the error's own text never reaches the reader.
    expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("This page could not be shown");
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Skip to content" })).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it("includes the styleguide routes (the type and colour guide and the chart gallery) in dev builds only", () => {
    const children = routes[0]?.children?.[0]?.children ?? [];
    expect(children.some((r) => r.path === "styleguide")).toBe(__STYLEGUIDE__);
    expect(children.some((r) => r.path === "styleguide/charts")).toBe(__STYLEGUIDE__);
  });
});
