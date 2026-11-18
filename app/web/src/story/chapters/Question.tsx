import { useMemo } from "react";
import { useApiResource } from "../../api";
import { gapSeriesList } from "../../charts/gap";
import { plainCompanyName } from "../../lib/companyName";
import { Prose } from "../../ui";
import { Chapter, Detail, Finding } from "../Chapter";
import { STORY_TICKER } from "../chapters";
import { StoryFigure } from "../StoryFigure";
import { questionLede } from "../sentences";

const TICKER = STORY_TICKER;
const LIKE = "In the 5,497 reports that train and check the models, 51.9% moved the stock by more than twice its typical day.";

/** Why earnings day is different: the share of past reports that moved a stock by more than twice its typical day, and one well-known company's largest recent move. */
export function Question() {
  return (
    <Chapter id="question">
      {(near) => <Body near={near} />}
    </Chapter>
  );
}

function Body({ near }: { near: boolean }) {
  const validation = useApiResource("validation", near);
  const company = useApiResource(`companies/${TICKER}`, near);
  const text = useMemo(() => {
    if (!validation.data && !validation.isError) return undefined;
    if (validation.data) return questionLede(validation.data.data, null);
    // Without the validation tables the sentence turns to the company shown, once its payload is in.
    if (!company.data && !company.isError) return undefined;
    const data = company.data?.data;
    return questionLede(null, data ? { name: plainCompanyName(data.company) || TICKER, series: gapSeriesList(data.price_paths.days, data.price_paths.paths.slice(0, 8)) } : null);
  }, [validation.data, validation.isError, company.data, company.isError]);
  const name = plainCompanyName(company.data?.data.company) || "NVIDIA";
  return (
    <>
      <Finding text={text} like={LIKE} label="Loading the finding" />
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
