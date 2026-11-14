import { EmptyState, Page, Plate } from "../ui";

export function Live() {
  return (
    <Page title="Live test" lead="Every prediction, locked before the report, beside what the stock did.">
      <Plate>
        <EmptyState title="This page is not built yet.">
          It will list each locked prediction with its outcome, the scoreboard on the reports every model predicted, and the reports still to
          come.
        </EmptyState>
      </Plate>
    </Page>
  );
}
