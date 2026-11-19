import { Prose } from "../../ui";
import { Finding } from "../Chapter";
import { useChapterResource } from "../useChapterData";
import { StoryFigure } from "../StoryFigure";
import { heldUpLede, modelYears } from "../sentences";
import { LIKE } from "../like";


/** The body of the chapter. Its words are in the page from the first render; the payloads behind its computed sentences are asked for when the chapter is near. */
export function HeldUpBody() {
  const validation = useChapterResource("validation");
  const events = useChapterResource("events");
  // The technology sentence names the years the tests cover, which come from the events; the sentence waits for them (or their failure).
  const lede = validation.data ? (events.data || events.isError ? heldUpLede(validation.data.data, modelYears(events.data?.data ?? null)) : undefined) : validation.isError ? null : undefined;
  return (
    <>
      <Finding text={lede} like={LIKE.heldUp} />
      <div className="chapter-figure">
        <StoryFigure kind="baseline" />
      </div>
      <div className="chapter-figure">
        <StoryFigure kind="tech" />
      </div>
      <Prose className="chapter-prose">
        <p>The validation years also picked each model’s settings, so even a small edge there would not settle the question: the sealed years will.</p>
        <p>The comparison of technology and the rest describes the size of moves in every year, so it holds whatever any model does.</p>
      </Prose>
    </>
  );
}
