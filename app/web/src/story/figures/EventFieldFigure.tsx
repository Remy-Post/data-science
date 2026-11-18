import { useApiResource } from "../../api";
import { EventField } from "../../charts/EventField";
import { EventFieldSkeleton } from "../../charts/skeletons";
import { figureState } from "../../charts/parts";

export default function EventFieldFigure() {
  const events = useApiResource("events");
  const early = figureState([events], <EventFieldSkeleton />, "the event field", true);
  if (early) return early;
  return events.data ? <EventField events={events.data.data} headingLevel={3} /> : null;
}
