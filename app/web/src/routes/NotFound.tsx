import type { ReactNode } from "react";
import { Link } from "react-router";
import { Page } from "../ui";

/**
 * One title and one sentence, with real links to the places a reader can go. `title` and `lead` are for a route that knows what was looked for
 * (an unknown company); `children` is for a route that holds its place while it finds out (the company page keeps its one-screen block, so the
 * footer does not move).
 */
export function NotFound({ children, title, lead }: { children?: ReactNode; title?: ReactNode; lead?: ReactNode }) {
  return (
    <Page
      title={title ?? "Page not found"}
      documentTitle="Page not found"
      lead={
        lead ?? (
          <>
            There is nothing at this address. Try the <Link to="/">story</Link>, the <Link to="/live">live test</Link> or the <Link to="/health">data</Link> page.
          </>
        )
      }
    >
      {children}
    </Page>
  );
}
