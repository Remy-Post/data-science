import { useApiResource } from "../api";
import { formatRange } from "../lib/format";
import { Nb } from "./Nb";
import { SourceBadge } from "./SourceBadge";

/**
 * The quiet footer, identical on every route: what the project is in one line, where the data came from and how
 * old it is (the source badge, read from the API's `meta`), and the build commit. The shell pushes it to the
 * bottom of short pages.
 */
export function Footer({ commit = __BUILD_COMMIT__ }: { commit?: string | null }) {
  const meta = useApiResource("meta");
  // The live window comes from the API (it starts on the first session of the test), never from a constant.
  const liveWindow = meta.data ? formatRange(meta.data.data.live_window.start, meta.data.data.live_window.end) : null;
  return (
    <footer className="gutters border-t border-hair">
      <div className="frame flex flex-col gap-2 py-8 text-13 text-ink-2">
        <p className="max-w-measure-13 text-pretty">
          COMP-4112 term project: a pre-registered test of whether free data predicts <Nb>Nasdaq-100</Nb> <Nb>earnings-day</Nb> moves{liveWindow ? `, ${liveWindow}` : ""}.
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
