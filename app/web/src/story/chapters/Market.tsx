import { useApiResource } from "../../api";
import { Prose } from "../../ui";
import { Detail, Finding } from "../Chapter";
import { StoryFigure } from "../StoryFigure";
import { day, marketLede } from "../sentences";

const LIKE = "Across the 19 scored reports with an options estimate, options priced an average move of 10.6% and the stocks moved an average of 11.6%.";

/** The body of the chapter: loaded when the chapter is near, so its payloads are asked for then. */
export default function Body() {
  const live = useApiResource("live");
  const surface = useApiResource("surface");
  const lede = live.data ? marketLede(live.data.data) : live.isError ? null : undefined;
  const since = surface.data?.data.meta.sessions[0];
  return (
    <>
      <Finding text={lede} like={LIKE} label="Loading the finding" />
      <div className="chapter-figure">
        <StoryFigure kind="heat" />
      </div>
      <Prose className="chapter-prose">
        <p>
          An option pays off when the share price moves far enough, so its price says how big a move the market is paying for. Add the price of a call and a put
          at the same strike, divide by the share price, and the result is the implied move: the size of move, up or down, that options are pricing in.
        </p>
        <p>
          Past implied moves are sold by data vendors, so this project records its own: the option prices of every stock in the study, twice a trading day{since ? ` since ${day(since)}` : ""}, from Cboe’s delayed quotes.
        </p>
      </Prose>
      <Detail to="/health">The option snapshots, run by run</Detail>
    </>
  );
}
