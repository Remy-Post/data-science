import { useApiResource } from "../../api";
import { Prose } from "../../ui";
import { Finding } from "../Chapter";
import { StoryFigure } from "../StoryFigure";
import { heldUpLede } from "../sentences";
import { LIKE } from "../like";


/** The body of the chapter: loaded when the chapter is near, so its payloads are asked for then. */
export default function Body() {
  const validation = useApiResource("validation");
  const lede = validation.data ? heldUpLede(validation.data.data) : validation.isError ? null : undefined;
  return (
    <>
      <Finding text={lede} like={LIKE.heldUp} label="Loading the finding" />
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
