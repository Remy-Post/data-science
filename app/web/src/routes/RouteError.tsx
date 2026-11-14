import { isRouteErrorResponse, useRouteError } from "react-router";
import { ErrorState, Page, Plate } from "../ui";

/**
 * What a route shows when it throws: a plain sentence, never a stack trace. It renders inside the shell, so the
 * nav, the skip link and the footer stay, and the reader can go elsewhere or try again. The title says what
 * happened once; the state below says what was known.
 */
export function RouteError() {
  const error = useRouteError();
  const detail = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : error instanceof Error ? error.message : null;
  return (
    <Page title="This page could not be shown">
      <Plate>
        <ErrorState
          title={detail ? `The error was: ${detail}.` : "Nothing more is known."}
          onRetry={() => {
            window.location.reload();
          }}
        />
      </Plate>
    </Page>
  );
}
