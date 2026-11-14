import { isRouteErrorResponse, useRouteError } from "react-router";
import { ErrorState, Page, Plate } from "../ui";

/**
 * What a route shows when it throws: a plain sentence, never a stack trace. It renders inside the shell, so the
 * nav, the skip link and the footer stay, and the reader can go elsewhere or try again.
 */
export function RouteError() {
  const error = useRouteError();
  const detail = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : error instanceof Error ? error.message : null;
  return (
    <Page title="Something went wrong">
      <Plate>
        <ErrorState
          title="This page could not be shown."
          onRetry={() => {
            window.location.reload();
          }}
        >
          {detail ? `The error was: ${detail}.` : "Try again, or use the links above."}
        </ErrorState>
      </Plate>
    </Page>
  );
}
