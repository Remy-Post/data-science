import { createBrowserRouter, type RouteObject } from "react-router";
import { Shell } from "./Shell";
import { Company } from "./routes/Company";
import { Data } from "./routes/Data";
import { Live } from "./routes/Live";
import { NotFound } from "./routes/NotFound";
import { RouteError } from "./routes/RouteError";
import { Runs } from "./routes/Runs";
import { Story } from "./routes/Story";

const routes: RouteObject[] = [
  {
    element: <Shell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Story /> },
      { path: "live", element: <Live /> },
      { path: "company/:ticker", element: <Company /> },
      { path: "data", element: <Data /> },
      { path: "runs", element: <Runs /> },
      // /styleguide exists in dev and in screenshot builds only (see vite.config.ts).
      ...(__STYLEGUIDE__
        ? [{ path: "styleguide", lazy: async () => ({ Component: (await import("./styleguide/Styleguide")).Styleguide }) }]
        : []),
      { path: "*", element: <NotFound /> },
    ],
  },
];

export function createRouter() {
  return createBrowserRouter(routes);
}

export { routes };
