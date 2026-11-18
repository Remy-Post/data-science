import { Link } from "react-router";
import { useApiResource } from "../../api";
import { StoryFigure } from "../StoryFigure";
import { TextSkeleton } from "../TextSkeleton";
import { ledeFor } from "../sentences";

/** A verdict of the usual length, for the skeleton: it wraps onto as many lines as the real one will. */
const LIKE_VERDICT = "Too early to call: after 15 reports that all three predicted, each stock’s own history (B0) is closest, missing by 3.44 points on average, against 3.78 for the model (v0) and 3.91 for the options market.";

/**
 * The lede under the page title: the scoreboard's finding as the verdict so far, dated with the copy's day when the figures are not
 * live. It waits for the live payload, holds a bar of the same shape meanwhile, and is not there when the reports could not be loaded
 * (the break below says so).
 */
export function Verdict() {
  const live = useApiResource("live");
  if (live.data) return <>{ledeFor(live.data.source, live.data.generatedAt, live.data.data)}</>;
  if (live.isError) return null;
  return <TextSkeleton like={LIKE_VERDICT} label="Loading the verdict" />;
}

/** The first screen's figure: the break, wide, on the newest scored report, with the link to every locked prediction. */
export function Opening() {
  return (
    <section id="verdict" aria-label="The verdict so far" className="opening">
      <StoryFigure kind="break" eager />
      <p className="mt-6 max-w-measure">
        <Link to="/live">Every locked prediction, with its outcome</Link>
      </p>
    </section>
  );
}
