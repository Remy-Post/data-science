import { useApiResource } from "../../api";
import { ImpliedHeatmap } from "../../charts/ImpliedHeatmap";
import { HeatmapSkeleton } from "../../charts/skeletons";
import { figureState } from "../../charts/parts";
import { heatScope } from "../../charts/heatmap";
import { yearOfData } from "../../lib/dayYear";

export default function HeatmapFigure() {
  const surface = useApiResource("surface");
  const early = figureState([surface], <HeatmapSkeleton />, "the implied-move heatmap", true);
  if (early) return early;
  return surface.data ? <ImpliedHeatmap surface={surface.data.data} headingLevel={3} collapseRest caption={heatScope(surface.data.data, yearOfData(surface.data.data.data_as_of) ?? undefined)} /> : null;
}
