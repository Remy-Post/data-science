import { Link } from "react-router";
import { Page } from "../ui";

/** One title and one sentence, with real links to the places a reader can go. */
export function NotFound() {
  return (
    <Page
      title="Page not found"
      lead={
        <>
          There is nothing at this address. Try the <Link to="/">story</Link>, the <Link to="/live">live test</Link> or the{" "}
          <Link to="/health">data</Link> page.
        </>
      }
    />
  );
}
