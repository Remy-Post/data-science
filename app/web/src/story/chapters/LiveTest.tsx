import { useApiResource } from "../../api";
import { Prose, Seal, TickerLink } from "../../ui";
import { Detail, Finding } from "../Chapter";
import { StoryFigure } from "../StoryFigure";
import { firstLock, liveProgress } from "../sentences";

const LIKE = "19 predictions are locked and 19 of them are scored, 10 of 27 trading days into the test.";

/** The body of the chapter: loaded when the chapter is near, so its payloads are asked for then. */
export default function Body() {
  const live = useApiResource("live");
  const meta = useApiResource("meta");
  const waiting = (live.isPending || meta.isPending) && !live.isError;
  const lede = live.data ? liveProgress(live.data.data, meta.data?.data ?? null) : live.isError ? null : waiting ? undefined : null;
  const lock = live.data ? firstLock(live.data.data) : null;
  return (
    <>
      <Finding text={lede} like={LIKE} label="Loading the finding" />
      <div className="chapter-figure">
        <StoryFigure kind="score" />
      </div>
      <div className="chapter-figure">
        <StoryFigure kind="running" />
      </div>
      <Prose className="chapter-prose">
        <p>
          A prediction is locked when it is saved, with the time, before the company reports, and it is never rewritten. The lock time is the time of the
          commit that saved it in the project’s git history, so it can be checked afterwards.
        </p>
        {lock ? (
          <div>
            <p className="text-13 text-ink-2">The first prediction of the test, <TickerLink ticker={lock.ticker} />’s:</p>
            <Seal lockedAt={lock.lockedAt} />
          </div>
        ) : null}
      </Prose>
      <Detail to="/live">The full ledger, report by report</Detail>
    </>
  );
}
