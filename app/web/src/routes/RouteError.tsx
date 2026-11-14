import { isRouteErrorResponse, useRouteError } from "react-router";
import { ErrorState, Page, Plate } from "../ui";

/** What a route shows when it throws: a plain sentence, never a stack trace. */
export function RouteError() {
  const error = useRouteError();
  const detail = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : error instanceof Error ? error.message : null;
  return (
    <Page wide title="Something went wrong">
      <Plate className="mt-12">
        <ErrorState title="This page could not be shown.">
          {detail ? `The error was: ${detail}.` : "Reload the page to try again."}
        </ErrorState>
      </Plate>
    </Page>
  );
}
