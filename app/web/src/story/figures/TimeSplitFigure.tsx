import { useApiResource } from "../../api";
import { figureState } from "../../charts/parts";
import { TimeSplit } from "../../charts/TimeSplit";
import { TimeSplitSkeleton } from "../../charts/TimeSplitSkeleton";
import { Figure } from "../../ui";
import { fittedCounts } from "../sentences";

export default function TimeSplitFigure() {
  const events = useApiResource("events");
  // The validation tables give the counts the models are fitted and compared on; without them the figure is the split alone.
  const validation = useApiResource("validation");
  const early = figureState([events], <TimeSplitSkeleton />, "the split of the reports");
  if (early) return early;
  // The note on the fitted counts waits for the tables, so it does not arrive under a figure that is already drawn; if they fail the split is drawn without it.
  if (validation.isPending) return <Figure loading><TimeSplitSkeleton /></Figure>;
  return events.data ? <TimeSplit events={events.data.data} headingLevel={3} fitted={fittedCounts(validation.data?.data ?? null)} /> : null;
}
