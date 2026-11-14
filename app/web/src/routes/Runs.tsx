import { EmptyState, Page, Plate } from "../ui";

export function Runs() {
  return (
    <Page wide title="Runs" lead="The operator’s page: start a quota-free job and read its output.">
      <Plate className="mt-12">
        <EmptyState title="This page is not built yet.">
          It will run the fixed set of jobs behind a bearer token, as the first version did. It never registers a prediction.
        </EmptyState>
      </Plate>
    </Page>
  );
}
