import { useApiResource } from "../../api";
import { TechSplit } from "../../charts/TechSplit";
import { TechSplitSkeleton } from "../../charts/skeletons";
import { figureState } from "../../charts/parts";

export default function TechFigure() {
  const events = useApiResource("events");
  const early = figureState([events], <TechSplitSkeleton />, "the comparison of technology and the rest");
  if (early) return early;
  return events.data ? <TechSplit events={events.data.data} headingLevel={3} /> : null;
}
