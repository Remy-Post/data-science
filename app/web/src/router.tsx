import { createBrowserRouter, type RouteObject } from "react-router";
import { Shell } from "./Shell";
import { Company } from "./routes/Company";
import { Health } from "./routes/Health";
import { Live } from "./routes/Live";
import { NotFound } from "./routes/NotFound";
import { RouteError } from "./routes/RouteError";
import { Runs } from "./routes/Runs";
import { Story } from "./routes/Story";

/**
 * The shell (nav, skip link, footer) wraps a pathless route that owns the error boundary, so a page that throws
 * is replaced by an error state inside the shell. `extra` is for tests.
 */
export function buildRoutes(extra: RouteObject[] = []): RouteObject[] {
  return [
    {
      element: <Shell />,
      children: [
        {
          errorElement: <RouteError />,
          children: [
            { index: true, element: <Story /> },
            { path: "live", element: <Live /> },
            { path: "company/:ticker", element: <Company /> },
            // /health, not /data: Caddy serves the offline copy under /data/*. The nav calls it "Data".
            { path: "health", element: <Health /> },
            { path: "runs", element: <Runs /> },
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
