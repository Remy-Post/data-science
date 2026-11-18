import { Prose } from "../../ui";
import { Detail, Finding } from "../Chapter";
import { useChapterResource } from "../useChapterData";
import { StoryFigure } from "../StoryFigure";
import { asOfPrefix } from "../../lib/format";
import { yearOfData } from "../../lib/dayYear";
import { day, marketLede } from "../sentences";
import { LIKE } from "../like";


/** The body of the chapter. Its words are in the page from the first render; the payloads behind its computed sentences are asked for when the chapter is near. */
export function MarketBody() {
  const live = useChapterResource("live");
  const surface = useChapterResource("surface");
  const lede = live.data ? asOfPrefix(live.data.source, live.data.generatedAt) + marketLede(live.data.data) : live.isError ? null : undefined;
  const since = surface.data?.data.meta.sessions[0];
  return (
    <>
      <Finding text={lede} like={LIKE.market} />
      <div className="chapter-figure">
        <StoryFigure kind="heat" />
      </div>
      <Prose className="chapter-prose">
        <p>
          An option pays off when the share price moves far enough, so its price says how big a move the market is paying for. Add the price of a call and a put
          at the same strike, divide by the share price, and the result is the implied move: the size of move, up or down, that options are pricing in.
        </p>
        <p>
          Past implied moves are sold by data vendors, so this project records its own: the option prices of every stock in the study, twice a trading day{since ? ` since ${day(since, yearOfData(surface.data?.data.data_as_of))}` : ""}, from Cboe’s delayed quotes.
        </p>
      </Prose>
      <Detail to="/health">The option snapshots, run by run</Detail>
    </>
  );
}
