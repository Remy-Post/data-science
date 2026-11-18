import { useApiResource } from "../../api";
import { BreakSkeleton } from "../../charts/BreakSkeleton";
import { TheBreak } from "../../charts/TheBreak";
import { figureState } from "../../charts/parts";
import { Figure } from "../../ui";

/** The story's opening: the break on the newest scored report (it reads the live payload and the session list). */
export default function BreakFigure() {
  const live = useApiResource("live");
  const meta = useApiResource("meta");
  const early = figureState([live], <BreakSkeleton />, "the break", true);
  if (early) return early;
  if (meta.isPending)
    return (
      <Figure wide loading>
        <BreakSkeleton />
      </Figure>
    );
  return live.data ? <TheBreak live={live.data.data} sessions={meta.data?.data.live_window.session_dates ?? []} headingLevel={2} tightReadout /> : null;
}
