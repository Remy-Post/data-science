import { useApiResource } from "../../api";
import { Prose } from "../../ui";
import { Chapter, Finding } from "../Chapter";
import { StoryFigure } from "../StoryFigure";
import { heldUpLede, modelsCompared } from "../sentences";

const LIKE = "On the validation years, no model beat a stock’s own history, and technology stocks do move more than the rest.";

/** The null result for H1 and the result for H2, each as plainly as the other. */
export function HeldUp() {
  return (
    <Chapter id="held-up">
      {(near) => <Body near={near} />}
    </Chapter>
  );
}

function Body({ near }: { near: boolean }) {
  const validation = useApiResource("validation", near);
  const lede = validation.data ? heldUpLede(validation.data.data) : validation.isError ? null : undefined;
  const n = modelsCompared(validation.data?.data ?? null);
  return (
    <>
      <Finding text={lede} like={LIKE} label="Loading the finding" />
      <div className="chapter-figure">
        <StoryFigure kind="baseline" />
      </div>
      <div className="chapter-figure">
        <StoryFigure kind="tech" />
      </div>
      <Prose className="chapter-prose">
        <p>
          A model counts as beating the baseline only if its whole 95% interval lies below zero and its adjusted p-value is under 0.05
          {n > 1 ? `. ${n} models are compared at once, and the adjustment guards against a lucky one` : ""}.
        </p>
        <p>The validation years also picked each model’s settings, so even a small edge there would not settle the question: the sealed years will.</p>
        <p>The comparison of technology and the rest describes the size of moves in every year, so it holds whatever any model does.</p>
      </Prose>
    </>
  );
}
