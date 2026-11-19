import { useApiResource } from "../api";
import { formatRange } from "../lib/format";
import { Nb } from "./Nb";
import { SourceBadge } from "./SourceBadge";

/**
 * The room the live window's dates take at the end of the footer's first sentence, held while they wait: the sentence is a line longer with them,
 * and on a short page the footer is on screen, so a line more or less would move it when the answer arrives. Drawn as a bar (invisible once it has failed) and never read;
 * the source line below needs no room of its own ("Checking the data source." and the badge are one line each).
 */
const WINDOW_ROOM = formatRange("2026-11-04", "2026-12-11") ?? "";

/**
 * The quiet footer, identical on every route: what the project is in one line, where the data came from and how
 * old it is (the source badge, read from the API's `meta`), and the build commit. The shell pushes it to the
 * bottom of short pages.
 */
export function Footer({ commit = __BUILD_COMMIT__ }: { commit?: string | null }) {
  const meta = useApiResource("meta");
  // The live window comes from the API (it starts on the first session of the test), never from a constant.
  const liveWindow = meta.data ? formatRange(meta.data.data.live_window.start, meta.data.data.live_window.end) : null;
  // Until the answer is in, the sentence keeps the room the dates take (a bar, as the pages' ledes do); if it never comes the room stays, invisible, and the
  // failure is said in the line below.
  const windowText = liveWindow ? `, ${liveWindow}` : null;
  return (
    <footer className="gutters border-t border-hair">
      <div className="frame flex flex-col gap-2 py-8 text-13 text-ink-2">
        <p className="max-w-measure-13 text-pretty">
          COMP-4112 term project: a pre-registered test of whether free data predicts <Nb>Nasdaq-100</Nb> <Nb>earnings-day</Nb> moves
          {windowText ?? (
            <span aria-hidden className={meta.isError ? "invisible select-none" : "bg-hair box-decoration-clone text-hair select-none"}>
              , {WINDOW_ROOM}
            </span>
          )}
          .
        </p>
        {meta.data ? (
          <SourceBadge source={meta.data.source} dataAsOf={meta.data.dataAsOf} generatedAt={meta.data.generatedAt} />
        ) : meta.isError ? (
          <p>No data source can be reached.</p>
        ) : (
          <p>Checking the data source.</p>
        )}
        {commit ? (
          <p>
            Build <span className="font-mono text-12">{commit}</span>
          </p>
        ) : null}
      </div>
    </footer>
  );
}
