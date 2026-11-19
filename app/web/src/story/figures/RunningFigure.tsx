import { useApiResource } from "../../api";
import { RunningError } from "../../charts/RunningError";
import { RunningSkeleton } from "../../charts/skeletons";
import { figureState } from "../../charts/parts";

export default function RunningFigure() {
  const live = useApiResource("live");
  const meta = useApiResource("meta");
  const early = figureState([live, meta], <RunningSkeleton />, "the running error");
  if (early) return early;
  return live.data && meta.data ? <RunningError live={live.data.data} meta={meta.data.data} headingLevel={3} /> : null;
}
