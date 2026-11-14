import { EmptyState, Nb, Page, Plate } from "../ui";

export function Runs() {
  return (
    <Page title="Runs" lead={
        <>
          The operator’s page: start a <Nb>quota-free</Nb> job and read its output.
        </>
      }>
      <Plate>
        <EmptyState title="This page is not built yet.">
          It will run the fixed set of jobs behind a bearer token, as the first version did. It never registers a prediction.
        </EmptyState>
      </Plate>
    </Page>
  );
}
