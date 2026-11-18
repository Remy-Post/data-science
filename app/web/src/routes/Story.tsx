import { Nb, Page } from "../ui";
import { ChapterRail } from "../story/ChapterRail";
import { Data } from "../story/chapters/Data";
import { HeldUp } from "../story/chapters/HeldUp";
import { Limits } from "../story/chapters/Limits";
import { LiveTest } from "../story/chapters/LiveTest";
import { Market } from "../story/chapters/Market";
import { Models } from "../story/chapters/Models";
import { Opening, Verdict } from "../story/chapters/Opening";
import { Question } from "../story/chapters/Question";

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
          <Question />
          <Data />
          <Market />
          <Models />
          <HeldUp />
          <LiveTest />
          <Limits />
        </div>
      </div>
    </Page>
  );
}
