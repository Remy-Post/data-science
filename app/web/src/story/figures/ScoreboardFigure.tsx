import { useApiResource } from "../../api";
import { Scoreboard } from "../../charts/Scoreboard";
import { ScoreboardSkeleton } from "../../charts/skeletons";
import { figureState } from "../../charts/parts";

export default function ScoreboardFigure() {
  const live = useApiResource("live");
  const early = figureState([live], <ScoreboardSkeleton />, "the scoreboard");
  if (early) return early;
  return live.data ? <Scoreboard live={live.data.data} headingLevel={3} /> : null;
}
