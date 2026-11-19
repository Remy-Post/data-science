import { Link } from "react-router";
import { EmptyState, Prose, Skeleton } from "../../ui";
import { Finding } from "../Chapter";
import { useChapterResource } from "../useChapterData";
import { StoryFigure } from "../StoryFigure";
import { fitSentences, splitLede } from "../sentences";
import { LIKE } from "../like";


/** The body of the chapter. Its words are in the page from the first render; the payloads behind its computed sentences are asked for when the chapter is near. */
export function ModelsBody() {
  const meta = useChapterResource("meta");
  const events = useChapterResource("events");
  const lede = events.data ? splitLede(events.data.data) : events.isError ? null : undefined;
  const fit = events.data ? fitSentences(events.data.data, meta.data?.data ?? null) : null;
  return (
    <>
      <Finding text={lede} like={LIKE.models} />
      <div className="chapter-figure">
        <StoryFigure kind="split" />
      </div>
      <dl className="chapter-prose grid max-w-measure gap-6">
        <div>
          <dt className="font-semibold">B0, each stock’s own history</dt>
          <dd className="mt-1">
            Goes in: the stock’s last eight earnings-day moves. Comes out: their average size, as the predicted size of the next move.
          </dd>
        </div>
        <div>
          <dt className="font-semibold">v0, the linear model</dt>
          <dd className="mt-1">
            Goes in: past earnings-day moves, recent volatility and whether the report comes before the open or after the close. Comes out: a
            predicted size of move, from a linear regression on those inputs.
          </dd>
        </div>
      </dl>
      {events.data && !meta.isPending ? (
        fit ? (
          <Prose className="chapter-prose">
            <p>{fit}</p>
          </Prose>
        ) : null
      ) : events.isError ? (
        // The paragraph keeps the room it would take, as the sources and the limits do, so a failed payload does not pull the page up.
        <EmptyState className="chapter-prose story-pending-fit" title="How the models were fitted could not be loaded.">
          The <Link to="/health">data page</Link> says what is missing when it can be reached.
        </EmptyState>
      ) : (
        <div className="chapter-prose story-pending-fit">
          <Skeleton lines={5} label="Loading what each model learns from" className="max-w-measure" />
        </div>
      )}
    </>
  );
}
