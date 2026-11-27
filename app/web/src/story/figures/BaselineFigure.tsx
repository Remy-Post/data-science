import { useApiResource } from "../../api";
import { BaselineChart } from "../../charts/BaselineChart";
import { BaselineSkeleton } from "../../charts/skeletons";
import { figureState } from "../../charts/parts";

export default function BaselineFigure() {
  const validation = useApiResource("validation");
  const early = figureState([validation], <BaselineSkeleton />, "the comparison with the baseline");
  if (early) return early;
  return validation.data ? <BaselineChart validation={validation.data.data} headingLevel={3} /> : null;
}
