import { useApiResource } from "../../api";
import { figureState } from "../../charts/parts";
import { TimeSplit } from "../../charts/TimeSplit";
import { TimeSplitSkeleton } from "../../charts/TimeSplitSkeleton";

export default function TimeSplitFigure() {
  const events = useApiResource("events");
  const early = figureState([events], <TimeSplitSkeleton />, "the split of the reports");
  if (early) return early;
  return events.data ? <TimeSplit events={events.data.data} headingLevel={3} /> : null;
}
