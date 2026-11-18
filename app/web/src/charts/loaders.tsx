import { useApiResource } from "../api";
import { ChartSkeleton, Figure } from "../ui";
import { BaselineChart } from "./BaselineChart";
import { EventField } from "./EventField";
import { GapPath, GapPaths } from "./GapPath";
import { ImpliedHeatmap } from "./ImpliedHeatmap";
import { ImpliedHistory } from "./ImpliedHistory";
import { TechSplit } from "./TechSplit";
import { TheBreak } from "./TheBreak";
import { LedgerStrip } from "./LedgerStrip";
import { RunningError } from "./RunningError";
import { Scoreboard } from "./Scoreboard";
import { figureState } from "./parts";
import { BaselineSkeleton, BreakSkeleton, EventFieldSkeleton, GapPathSkeleton, GapPathsSkeleton, HeatmapSkeleton, ImpliedHistorySkeleton, RunningSkeleton, ScoreboardSkeleton, TechSplitSkeleton } from "./skeletons";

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

// ---- Part B

type Level = { headingLevel?: 2 | 3 };

export function StoryEventField({ headingLevel }: Level) {
  const events = useApiResource("events");
  const early = figureState([events], <EventFieldSkeleton />, "the event field", true);
  if (early) return early;
  return events.data ? <EventField events={events.data.data} {...(headingLevel ? { headingLevel } : {})} /> : null;
}

export function StoryTechSplit({ headingLevel }: Level) {
  const events = useApiResource("events");
  const early = figureState([events], <TechSplitSkeleton />, "the comparison of technology and the rest");
  if (early) return early;
  return events.data ? <TechSplit events={events.data.data} {...(headingLevel ? { headingLevel } : {})} /> : null;
}

export function StoryImpliedHeatmap({ headingLevel }: Level) {
  const surface = useApiResource("surface");
  const early = figureState([surface], <HeatmapSkeleton />, "the implied-move heatmap", true);
  if (early) return early;
  return surface.data ? <ImpliedHeatmap surface={surface.data.data} {...(headingLevel ? { headingLevel } : {})} /> : null;
}

/** The newest scored report with its price path; the story's opening. Reads the live payload, which carries the path once the API sends it. */
export function StoryBreak({ headingLevel }: Level) {
  const live = useApiResource("live");
  const meta = useApiResource("meta");
  const early = figureState([live], <BreakSkeleton />, "the break", true);
  if (early) return early;
  if (meta.isPending) return <Figure wide loading><BreakSkeleton /></Figure>;
  return live.data ? <TheBreak live={live.data.data} sessions={meta.data?.data.live_window.session_dates ?? []} {...(headingLevel ? { headingLevel } : {})} /> : null;
}

export function CompanyGapPath({ ticker, headingLevel }: Level & { ticker: string }) {
  const company = useApiResource(`companies/${ticker}`);
  const early = figureState([company], <GapPathSkeleton />, "the price path");
  if (early) return early;
  const data = company.data?.data;
  const path = data?.price_paths.paths[0];
  if (!data || !path) return data ? <GapPaths company={data.company} days={data.price_paths.days} paths={[]} {...(headingLevel ? { headingLevel } : {})} /> : null;
  return <GapPath company={data.company} days={data.price_paths.days} path={path} asOf={data.data_as_of} {...(headingLevel ? { headingLevel } : {})} />;
}

export function CompanyGapPaths({ ticker, headingLevel }: Level & { ticker: string }) {
  const company = useApiResource(`companies/${ticker}`);
  const early = figureState([company], <GapPathsSkeleton />, "the price paths");
  if (early) return early;
  const data = company.data?.data;
  return data ? <GapPaths company={data.company} days={data.price_paths.days} paths={data.price_paths.paths} asOf={data.data_as_of} {...(headingLevel ? { headingLevel } : {})} /> : null;
}

export function CompanyImpliedHistory({ ticker, headingLevel }: Level & { ticker: string }) {
  const company = useApiResource(`companies/${ticker}`);
  const early = figureState([company], <ImpliedHistorySkeleton />, "the implied history");
  if (early) return early;
  return company.data ? <ImpliedHistory company={company.data.data} {...(headingLevel ? { headingLevel } : {})} /> : null;
}
