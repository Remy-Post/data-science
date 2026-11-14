import { EmptyState, Nb, Page, Plate } from "../ui";

export function Story() {
  return (
    <Page
      size="display"
      title={
        <>
          Can free data predict a <Nb>Nasdaq-100</Nb> stock’s <Nb>earnings-day</Nb> move?
        </>
      }
      documentTitle="Story"
      lead={
        <>
          A <Nb>pre-registered</Nb> test against each stock’s own history and the options market.
        </>
      }
    >
      <Plate>
        <EmptyState title="The story is not built yet.">
          It will walk through the question, the data, the models, the validation and the live test, one graphic per chapter.
        </EmptyState>
      </Plate>
    </Page>
  );
}
