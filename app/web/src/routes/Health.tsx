import { Link } from "react-router";
import { EmptyState, Page, Plate } from "../ui";

export function Data() {
  return (
    <Page wide title="Data" lead="Where each source stands: how fresh it is, when its jobs last ran, what it covers.">
      <Plate className="mt-12">
        <EmptyState title="This page is not built yet.">
          It will show pipeline health from the API. The token-protected job runner is on its own page,{" "}
          <Link to="/runs">Runs</Link>.
        </EmptyState>
      </Plate>
    </Page>
  );
}
