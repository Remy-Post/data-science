import { EmptyState, Page, Plate } from "../ui";

export function Live() {
  return (
    <Page wide title="Live test" lead="Every prediction, locked before the report, beside what the stock did.">
      <Plate className="mt-12">
        <EmptyState title="This page is not built yet.">
          It will list each locked prediction with its outcome, the scoreboard on the reports every model predicted, and the
          reports still to come.
        </EmptyState>
      </Plate>
    </Page>
  );
}
