import { Link } from "react-router";
import { useApiResource } from "../api";
import { LiveLedger, LiveRunningError, LiveScoreboard } from "../charts";
import { liveLede } from "../lib/liveStatus";
import { Page, Plate } from "../ui";
import { ComingUp } from "./live/ComingUp";
import { HowToRead } from "./live/HowToRead";

/**
 * The lede: the computed sentence. It waits for the live window too (so the sentence never changes under the reader), shows
 * a skeleton the height of its two lines meanwhile, and says nothing when the reports could not be loaded (the figures
 * below say so). Inside a <p>, so it is made of spans.
 */
function Lede() {
  const live = useApiResource("live");
  const meta = useApiResource("meta");
  if (live.data && !meta.isPending) return <>{liveLede(live.data.data, meta.data?.data ?? null)}</>;
  if (live.isError && !live.data) return null;
  return (
    <span role="status" className="block">
      <span className="sr-only">Loading the state of the test</span>
      <span aria-hidden className="block">
        <span className="skeleton-bar w-full">&nbsp;</span>
        <br />
        <span className="skeleton-bar w-3/5">&nbsp;</span>
      </span>
    </span>
  );
}

/** `/live`: where the pre-registered test stands today, and proof that each prediction was locked first. */
export function Live() {
  return (
    <Page title="The live test" lead={<Lede />}>
      <Plate>
        <LiveScoreboard />
      </Plate>
      <Plate className="mt-18">
        <LiveRunningError />
      </Plate>
      <Plate className="mt-18">
        <LiveLedger />
      </Plate>
      <ComingUp />
      <HowToRead />
      <p className="mt-18 max-w-measure-15 text-15 text-pretty text-ink-2">
        Scoring is provisional: the site shows display values, and the official scorer is separate. Option prices come from Cboe’s
        delayed chains, prices from Tiingo, filing times from SEC EDGAR and the report calendar from Alpha Vantage. Each source, and how
        fresh it is, is on the <Link to="/health">data page</Link>.
      </p>
    </Page>
  );
}
