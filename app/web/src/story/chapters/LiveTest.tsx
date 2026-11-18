import { useApiResource } from "../../api";
import { Prose, Seal } from "../../ui";
import { Chapter, Detail, Finding } from "../Chapter";
import { StoryFigure } from "../StoryFigure";
import { firstLock, liveProgress } from "../sentences";

const LIKE = "19 predictions are locked and 19 of them are scored, 10 of 27 trading days into the test.";

/** How the test stands, and what it means that a prediction is locked before its report. */
export function LiveTest() {
  return (
    <Chapter id="live-test">
      {(near) => <Body near={near} />}
    </Chapter>
  );
}

function Body({ near }: { near: boolean }) {
  const live = useApiResource("live", near);
  const meta = useApiResource("meta", near);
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
            <p className="text-13 text-ink-2">The first prediction of the test, {lock.ticker}’s:</p>
            <Seal lockedAt={lock.lockedAt} />
          </div>
        ) : null}
      </Prose>
      <Detail to="/live">The full ledger, report by report</Detail>
    </>
  );
}
