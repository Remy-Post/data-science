import { createBrowserRouter, type RouteObject } from "react-router";
import { Shell } from "./Shell";
import { NotFound } from "./routes/NotFound";
import { RouteError } from "./routes/RouteError";

/**
 * Each working page is its own chunk, fetched when its route is first visited: the first load carries the shell, the story and what
 * every page shares, not the charts of /live or the tables of /health. (React Router waits for the chunk before it navigates, so a
 * page never shows half loaded.) The story is the front door: its chunk holds the chapters' words, and its figures are chunks of their own.
 */
const page = <K extends string>(load: () => Promise<Record<K, () => React.JSX.Element>>, name: K) => async () => ({ Component: (await load())[name] });

/**
 * The shell (nav, skip link, footer) wraps a pathless route that owns the error boundary, so a page that throws
 * is replaced by an error state inside the shell. `extra` is for tests.
 */
export function buildRoutes(extra: RouteObject[] = []): RouteObject[] {
  return [
    {
      element: <Shell />,
      // Drawn while the first page's chunk loads on a first visit: nothing yet (the page ground is already the right colour).
      HydrateFallback: () => null,
      children: [
        {
          errorElement: <RouteError />,
          children: [
            { index: true, lazy: page(() => import("./routes/Story"), "Story") },
            { path: "live", lazy: page(() => import("./routes/Live"), "Live") },
            { path: "company/:ticker", lazy: page(() => import("./routes/Company"), "Company") },
            // /health, not /data: Caddy serves the offline copy under /data/*. The nav calls it "Data".
            { path: "health", lazy: page(() => import("./routes/Health"), "Health") },
            { path: "runs", lazy: page(() => import("./routes/Runs"), "Runs") },
            // /styleguide exists in dev and in screenshot builds only (see vite.config.ts).
            ...(__STYLEGUIDE__
              ? [
                  { path: "styleguide", lazy: async () => ({ Component: (await import("./styleguide/Styleguide")).Styleguide }) },
                  { path: "styleguide/charts", lazy: async () => ({ Component: (await import("./styleguide/ChartGallery")).ChartGallery }) },
                ]
              : []),
            ...extra,
            { path: "*", element: <NotFound /> },
          ],
        },
      ],
    },
  ];
}

export const routes = buildRoutes();

export function createRouter() {
  return createBrowserRouter(routes);
}
