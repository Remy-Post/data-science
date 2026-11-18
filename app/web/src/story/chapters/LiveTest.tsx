import { Prose, Seal } from "../../ui";
import { Detail, Finding } from "../Chapter";
import { asOfPrefix } from "../../lib/format";
import { useChapterResource } from "../useChapterData";
import { StoryFigure } from "../StoryFigure";
import { firstLocks, liveProgress } from "../sentences";
import { LIKE } from "../like";


/** The body of the chapter. Its words are in the page from the first render; the payloads behind its computed sentences are asked for when the chapter is near. */
export function LiveTestBody() {
  const live = useChapterResource("live");
  const meta = useChapterResource("meta");
  const waiting = (live.isPending || meta.isPending) && !live.isError;
  const lede = live.data ? asOfPrefix(live.data.source, live.data.generatedAt) + liveProgress(live.data.data, meta.data?.data ?? null) : live.isError ? null : waiting ? undefined : null;
  const lock = live.data ? firstLocks(live.data.data) : null;
  return (
    <>
      <Finding text={lede} like={LIKE.liveTest} />
      <div className="chapter-figure">
        <StoryFigure kind="score" />
      </div>
      <div className="chapter-figure">
        <StoryFigure kind="running" />
      </div>
      <Prose className="chapter-prose">
        <p>
          Each prediction is written to the prediction file with its time before the company reports, and the file’s history in git shows it was not changed afterwards.
        </p>
        {lock ? (
          <div>
            <p className="text-13 text-ink-2">{lock.sentence}</p>
            <Seal lockedAt={lock.lockedAt} />
          </div>
        ) : null}
      </Prose>
      <Detail to="/live">The full ledger, report by report</Detail>
    </>
  );
}
