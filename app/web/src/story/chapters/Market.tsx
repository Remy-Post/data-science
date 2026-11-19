import { heatStat } from "../../charts/heatmap";
import { heatmapFinding } from "../../charts/findings";
import { Prose } from "../../ui";
import { Detail, Finding } from "../Chapter";
import { useChapterResource } from "../useChapterData";
import { StoryFigure } from "../StoryFigure";
import { asOfPrefix } from "../../lib/format";
import { yearOfData } from "../../lib/dayYear";
import { day, marketComparison } from "../sentences";
import { LIKE } from "../like";

/**
 * The body of the chapter. Its words are in the page from the first render; the payloads behind its computed sentences are asked for when
 * the chapter is near. The finding is the heatmap's own; the comparison of what options priced with what happened follows the figure.
 */
export function MarketBody() {
  const live = useChapterResource("live");
  const surface = useChapterResource("surface");
  const finding = surface.data ? heatmapFinding(heatStat(surface.data.data)) : surface.isError ? null : undefined;
  const comparison = live.data ? asOfPrefix(live.data.source, live.data.generatedAt) + marketComparison(live.data.data) : null;
  const since = surface.data?.data.meta.sessions[0];
  return (
    <>
      <Finding text={finding} like={LIKE.market} />
      <Prose className="chapter-prose">
        <p>An option’s price shows how big a move traders are paying for.</p>
      </Prose>
      <div className="chapter-figure">
        <StoryFigure kind="heat" />
      </div>
      <Prose className="chapter-prose">
        {comparison ? <p>{comparison}</p> : null}
        <p>
          Past implied moves are sold by data vendors, so this project records its own: the option prices of every stock in the study, twice a trading day{since ? ` since ${day(since, yearOfData(surface.data?.data.data_as_of))}` : ""}, from Cboe’s delayed quotes. The note under the figure says how an implied move is worked out.
        </p>
      </Prose>
      <Detail to="/health">The option snapshots, run by run</Detail>
    </>
  );
}
