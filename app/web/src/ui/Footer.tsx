import { useReportedSource } from "../lib/source";
import { SourceBadge } from "./SourceBadge";

/**
 * The quiet footer on every page: what the project is in one line, where the data on this page came from and how
 * old it is (once a page has loaded some), and the build commit. The shell pushes it to the bottom of short pages.
 */
export function Footer({ commit = __BUILD_COMMIT__ }: { commit?: string | null }) {
  const source = useReportedSource();
  return (
    <footer className="gutters border-t border-hair">
      <div className="frame flex flex-col gap-2 py-8 text-13 text-ink-2">
        <p className="max-w-measure text-pretty">
          COMP-4112 term project: a pre-registered test of whether free data predicts Nasdaq-100 earnings-day moves, Nov 5 to Dec 11, 2026.
        </p>
        {source ? <SourceBadge source={source.source} dataAsOf={source.dataAsOf} /> : null}
        {commit ? (
          <p>
            Build <span className="font-mono text-12">{commit}</span>
          </p>
        ) : null}
      </div>
    </footer>
  );
}
