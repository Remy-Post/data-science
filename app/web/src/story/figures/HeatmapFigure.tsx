import { useApiResource } from "../../api";
import { ImpliedHeatmap } from "../../charts/ImpliedHeatmap";
import { HeatmapSkeleton } from "../../charts/skeletons";
import { figureState } from "../../charts/parts";

export default function HeatmapFigure() {
  const surface = useApiResource("surface");
  const early = figureState([surface], <HeatmapSkeleton />, "the implied-move heatmap", true);
  if (early) return early;
  return surface.data ? <ImpliedHeatmap surface={surface.data.data} headingLevel={3} collapseRest /> : null;
}
