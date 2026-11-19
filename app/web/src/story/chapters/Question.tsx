import { useMemo } from "react";
import { gapSeriesList } from "../../charts/gap";
import { plainCompanyName } from "../../lib/companyName";
import { Prose } from "../../ui";
import { Detail, Finding } from "../Chapter";
import { STORY_TICKER } from "../chapters";
import { useChapterResource } from "../useChapterData";
import { StoryFigure } from "../StoryFigure";
import { modelYears, questionLede } from "../sentences";
import { LIKE } from "../like";

const TICKER = STORY_TICKER;

/** The body of the chapter. Its words are in the page from the first render; the payloads behind its computed sentences are asked for when the chapter is near. */
export function QuestionBody() {
  const validation = useChapterResource("validation");
  const events = useChapterResource("events");
  const company = useChapterResource(`companies/${TICKER}`);
  const text = useMemo(() => {
    if (!validation.data && !validation.isError) return undefined;
    // The years the sentence names come from the events; it waits for them (or for their failure) so it is written once.
    if (validation.data && !events.data && !events.isError) return undefined;
    if (validation.data) return questionLede(validation.data.data, null, modelYears(events.data?.data ?? null));
    // Without the validation tables the sentence turns to the company shown, once its payload is in.
    if (!company.data && !company.isError) return undefined;
    const data = company.data?.data;
    return questionLede(null, data ? { name: plainCompanyName(data.company) || TICKER, series: gapSeriesList(data.price_paths.days, data.price_paths.paths.slice(0, 8)) } : null);
  }, [validation.data, validation.isError, events.data, events.isError, company.data, company.isError]);
  const name = plainCompanyName(company.data?.data.company) || "NVIDIA";
  return (
    <>
      <Finding text={text} like={LIKE.question} />
      <div className="chapter-figure">
        <StoryFigure kind="gap" />
      </div>
      <Prose className="chapter-prose">
        <p>
          Four times a year a company reports its earnings, and its share price often moves more on that day than in the weeks before.
          The chart shows the largest move among {name}’s last eight reports: the price runs along, breaks at the report and carries on from a new level.
        </p>
        <p>
          The project asks whether free, public data can predict how big that move will be, and whether it can do so better than two
          benchmarks: the stock’s own history (B0) and the move the options market priced in before the report.
        </p>
        <p>
          The plan states three hypotheses. A model built on information available before the report beats the stock’s own history (H1).
          Technology stocks move more, and less predictably, than the rest (H2). Options price a bigger move than happens on average,
          except for AI-heavy companies (H3).
        </p>
      </Prose>
      <Detail to={`/company/${TICKER}`}>All of {name}’s earnings days</Detail>
    </>
  );
}
