import { Link } from "react-router";
import { EmptyState, Page, Plate } from "../ui";

export function NotFound() {
  return (
    <Page wide title="Page not found" lead="There is nothing at this address.">
      <Plate className="mt-12">
        <EmptyState title="No such page.">
          Go to the <Link to="/">story</Link>, the <Link to="/live">live test</Link> or the <Link to="/data">data</Link> page.
        </EmptyState>
      </Plate>
    </Page>
  );
}
