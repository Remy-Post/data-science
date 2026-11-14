import { ErrorState, Page, Plate } from "../ui";

/**
 * What a route shows when it throws: a plain sentence, never the error text or a stack trace. It renders inside the shell, so the
 * nav, the skip link and the footer stay, and the reader can go elsewhere or try again. The title says what
 * happened once; the state below says what was known.
 */
export function RouteError() {
  return (
    <Page title="This page could not be shown">
      <Plate>
        <ErrorState
          title="Try again, or use the links above."
          onRetry={() => {
            window.location.reload();
          }}
        />
      </Plate>
    </Page>
  );
}
