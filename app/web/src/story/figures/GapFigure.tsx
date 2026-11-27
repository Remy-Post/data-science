import { useApiResource } from "../../api";
import { GapPath } from "../../charts/GapPath";
import { GapPathSkeleton } from "../../charts/skeletons";
import { figureState } from "../../charts/parts";
import { EmptyState, Figure } from "../../ui";
import { STORY_TICKER } from "../chapters";
import { largestMove } from "../sentences";

/** The largest move among NVIDIA's last eight reports, as one gap path. */
export default function GapFigure() {
  const company = useApiResource(`companies/${STORY_TICKER}`);
  const early = figureState([company], <GapPathSkeleton />, "the price path");
  if (early) return early;
  const data = company.data?.data;
  if (!data) return null;
  const pick = largestMove(data.price_paths.days, data.price_paths.paths);
  if (!pick) return <Figure state={<EmptyState title={`No report of ${data.ticker} has a price path to show.`}>The path appears once a report’s reaction-day close is in the data.</EmptyState>} />;
  return <GapPath company={data.company} days={data.price_paths.days} path={pick.path} asOf={data.data_as_of} headingLevel={3} />;
}
