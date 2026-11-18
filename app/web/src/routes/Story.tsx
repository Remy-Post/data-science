import { Nb, Page } from "../ui";
import { Chapter } from "../story/Chapter";
import { ChapterRail } from "../story/ChapterRail";
import { Opening, Verdict } from "../story/chapters/Opening";

/**
 * `/`, the story: one scrolling page of eight chapters in the order of docs/v1/PAGES.md. The page title is the question and the
 * lede is the scoreboard's verdict so far; the break (chart 10) opens the page; then the question, the data, the market's guess, the
 * models, what held up, the live test and the limits. Each chapter's figures are chunks of their own, fetched when the chapter is
 * near. Nothing is pinned or moved by scrolling.
 */
export function Story() {
  return (
    <Page
      size="display"
      title={
        <>
          Can free data predict how far a stock moves on <Nb>earnings day</Nb>?
        </>
      }
      documentTitle="Can free data predict earnings-day moves?"
      lead={<Verdict />}
    >
      <div className="story">
        <ChapterRail />
        <div className="story-chapters">
          <Opening />
          <Chapter id="question" load={() => import("../story/chapters/Question")} />
          <Chapter id="data" load={() => import("../story/chapters/Data")} />
          <Chapter id="market" load={() => import("../story/chapters/Market")} />
          <Chapter id="models" load={() => import("../story/chapters/Models")} />
          <Chapter id="held-up" load={() => import("../story/chapters/HeldUp")} />
          <Chapter id="live-test" load={() => import("../story/chapters/LiveTest")} />
          <Chapter id="limits" load={() => import("../story/chapters/Limits")} />
        </div>
      </div>
    </Page>
  );
}
