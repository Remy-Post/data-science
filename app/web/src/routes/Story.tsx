import { EmptyState, Page } from "../ui";

export function Story() {
  return (
    <Page
      title="Can free data predict a Nasdaq-100 stock’s earnings-day move?"
      documentTitle="Story"
      lead="A pre-registered test against each stock’s own history and the options market."
    >
      <EmptyState className="mt-12" title="The story is not built yet.">
        It will walk through the question, the data, the models, the validation and the live test, one graphic per chapter.
      </EmptyState>
    </Page>
  );
}
