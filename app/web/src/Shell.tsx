import { useEffect, useRef } from "react";
import { Outlet, ScrollRestoration, useLocation } from "react-router";
import { SourceProvider } from "./lib/source";
import { Footer, Nav } from "./ui";

/** After a client-side navigation, move focus to the new page so keyboard and screen-reader users start at its top. */
function FocusOnNavigate() {
  const { pathname } = useLocation();
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [pathname]);
  return null;
}

/** Skip link, nav, the page, the footer (pushed to the bottom of short pages by the flex column on #root). */
export function Shell() {
  return (
    <SourceProvider>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-gutter focus:top-2 focus:z-10 focus:rounded-control focus:border focus:border-control focus:bg-raised focus:px-4 focus:py-2"
      >
        Skip to content
      </a>
      <Nav />
      <Outlet />
      <Footer />
      <FocusOnNavigate />
      <ScrollRestoration />
    </SourceProvider>
  );
}
