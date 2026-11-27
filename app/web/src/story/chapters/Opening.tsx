import { Link } from "react-router";
import { useApiResource } from "../../api";
import { Button, HeldText } from "../../ui";
import { StoryFigure } from "../StoryFigure";
import { TextSkeleton } from "../TextSkeleton";
import { ledeFor } from "../verdict";
import { LIKE } from "../like";

/** A verdict of the usual length, for the skeleton: it wraps onto as many lines as the real one will. */

/**
 * The lede under the page title: the scoreboard's finding as the verdict so far, dated with the copy's day when the figures are not
 * live. It waits for the live payload, holds a bar of the same shape meanwhile, and is not there when the reports could not be loaded
 * (the break below says so).
 */
export function Verdict() {
  const live = useApiResource("live");
  if (live.data) return <>{ledeFor(live.data.source, live.data.generatedAt, live.data.data)}</>;
  if (live.isError)
    // The sentence holds the room of the verdict it replaces, so the first figure does not jump up when the failure arrives.
    return (
      <HeldText room={LIKE.verdict}>
        The live figures could not be loaded.{" "}
        <Button
          variant="quiet"
          onClick={() => {
            void live.refetch();
          }}
        >
          Try again
        </Button>
      </HeldText>
    );
  return <TextSkeleton like={LIKE.verdict} label="Loading the verdict" />;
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
