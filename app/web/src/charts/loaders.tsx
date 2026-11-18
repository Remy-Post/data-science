import { useApiResource } from "../api";
import { ChartSkeleton, Figure } from "../ui";
import { BaselineChart } from "./BaselineChart";
import { LedgerStrip } from "./LedgerStrip";
import { RunningError } from "./RunningError";
import { Scoreboard } from "./Scoreboard";
import { figureState } from "./parts";
import { BaselineSkeleton, RunningSkeleton, ScoreboardSkeleton } from "./skeletons";

// Each chart wired to its API resource: a skeleton with the chart's real structure while it loads, an error that
// replaces the title (with "Try again") when it failed, the chart otherwise.

export function LiveLedger({ headingLevel }: { headingLevel?: 2 | 3 }) {
  const live = useApiResource("live");
  // The session list words how late the results came, so the ledger waits for it too (its wording and its readout band
  // must not change when meta arrives after live). If meta fails, the ledger still draws, with plainer words.
  const meta = useApiResource("meta");
  const skeleton = <ChartSkeleton rows={8} label="Loading the ledger" />;
  const early = figureState([live], skeleton, "the ledger");
  if (early) return early;
  if (meta.isPending) return <Figure loading>{skeleton}</Figure>;
  return live.data ? <LedgerStrip live={live.data.data} sessions={meta.data?.data.live_window.session_dates ?? []} {...(headingLevel ? { headingLevel } : {})} /> : null;
}

/** `definitions` is where the page defines its terms (an in-page link such as "#how-to-read"); the scoreboard's note links to it. */
export function LiveScoreboard({ headingLevel, definitions }: { headingLevel?: 2 | 3; definitions?: string }) {
  const live = useApiResource("live");
  const early = figureState([live], <ScoreboardSkeleton />, "the scoreboard");
  if (early) return early;
  return live.data ? <Scoreboard live={live.data.data} {...(headingLevel ? { headingLevel } : {})} {...(definitions ? { definitions } : {})} /> : null;
}

export function LiveRunningError({ headingLevel }: { headingLevel?: 2 | 3 }) {
  const live = useApiResource("live");
  const meta = useApiResource("meta");
  const early = figureState([live, meta], <RunningSkeleton />, "the running error");
  if (early) return early;
  return live.data && meta.data ? <RunningError live={live.data.data} meta={meta.data.data} {...(headingLevel ? { headingLevel } : {})} /> : null;
}

export function ValidationBaseline({ headingLevel }: { headingLevel?: 2 | 3 }) {
  const validation = useApiResource("validation");
  const early = figureState([validation], <BaselineSkeleton />, "the comparison with the baseline");
  if (early) return early;
  return validation.data ? <BaselineChart validation={validation.data.data} {...(headingLevel ? { headingLevel } : {})} /> : null;
}
