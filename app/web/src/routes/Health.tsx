import { Link } from "react-router";
import { EmptyState, Page, Plate } from "../ui";

// The route is /health, not /data: Caddy serves the offline copy under /data/*, so app routes stay out of that prefix.
export function Health() {
  return (
    <Page title="Data" lead="Where each source stands: how fresh it is, when its jobs last ran, what it covers.">
      <Plate>
        <EmptyState title="This page is not built yet.">
          It will show pipeline health from the API. The token-protected job runner is on its own page, <Link to="/runs">Runs</Link>.
        </EmptyState>
      </Plate>
    </Page>
  );
}
