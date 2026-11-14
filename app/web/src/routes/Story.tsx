import { EmptyState, Page, Plate } from "../ui";

export function Story() {
  return (
    <Page
      size="display"
      title={
        <>
          Can free data predict a <span className="whitespace-nowrap">Nasdaq-100</span> stock’s <span className="whitespace-nowrap">earnings-day</span> move?
        </>
      }
      documentTitle="Story"
      lead="A pre-registered test against each stock’s own history and the options market."
    >
      <Plate>
        <EmptyState title="The story is not built yet.">
          It will walk through the question, the data, the models, the validation and the live test, one graphic per chapter.
        </EmptyState>
      </Plate>
    </Page>
  );
}
