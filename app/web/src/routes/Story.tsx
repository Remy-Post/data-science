import { Nb, Page } from "../ui";
import { Chapter } from "../story/Chapter";
import { ChapterRail } from "../story/ChapterRail";
import { LoadAllProvider } from "../story/LoadAll";
import { DataBody } from "../story/chapters/Data";
import { HeldUpBody } from "../story/chapters/HeldUp";
import { LimitsBody } from "../story/chapters/Limits";
import { LiveTestBody } from "../story/chapters/LiveTest";
import { MarketBody } from "../story/chapters/Market";
import { ModelsBody } from "../story/chapters/Models";
import { Opening, Verdict } from "../story/chapters/Opening";
import { QuestionBody } from "../story/chapters/Question";

/**
 * `/`, the story: one scrolling page of eight chapters in the order of docs/v1/PAGES.md. The page title is the question and the
 * lede is the scoreboard's verdict so far; the break (chart 10) opens the page; then the question, the data, the market's guess, the
 * models, what held up, the live test and the limits. The chapters' words are in the route's own chunk, so the whole text is in the page
 * (and in find-in-page, print and the reading order) from the first render. Their figures are chunks of their own, fetched when the figure
 * is near, and all at once at the first Tab, when focus enters the story or when the page is printed. Nothing is pinned or moved by scrolling.
 */
export function Story() {
  return (
    <Page
      size="story"
      title={
        <>
          Can free data predict how far a stock moves on <Nb>earnings day</Nb>?
        </>
      }
      documentTitle="Can free data predict earnings-day moves?"
      lead={<Verdict />}
    >
      <LoadAllProvider>
        <div className="story">
          <ChapterRail />
          <div className="story-chapters">
            <Opening />
            <Chapter id="question">
              <QuestionBody />
            </Chapter>
            <Chapter id="data">
              <DataBody />
            </Chapter>
            <Chapter id="market">
              <MarketBody />
            </Chapter>
            <Chapter id="models">
              <ModelsBody />
            </Chapter>
            <Chapter id="held-up">
              <HeldUpBody />
            </Chapter>
            <Chapter id="live-test">
              <LiveTestBody />
            </Chapter>
            <Chapter id="limits">
              <LimitsBody />
            </Chapter>
          </div>
        </div>
      </LoadAllProvider>
    </Page>
  );
}
