import { useState } from "react";
import { Link } from "react-router";
import { useApiResource } from "../api";
import { LiveLedger, LiveRunningError, LiveScoreboard } from "../charts";
import { NBSP } from "../lib/format";
import { liveLede } from "../lib/liveStatus";
import { Page, Plate } from "../ui";
import { ComingUp } from "./live/ComingUp";
import { HowToRead } from "./live/HowToRead";

/**
 * The lede: the computed sentence. It waits for the live window too (so the sentence never changes under the reader), shows
 * a skeleton of the same shape meanwhile, and says nothing when the reports could not be loaded (the figures
 * below say so). Inside a <p>, so it is made of spans.
 */
function Lede() {
  const live = useApiResource("live");
  const meta = useApiResource("meta");
  if (live.data && !meta.isPending) return <>{liveLede(live.data.data, meta.data?.data ?? null)}</>;
  if (live.isError && !live.data) return null;
  // The skeleton is a sentence of the usual length in transparent text on a flat bar, so it wraps onto as many lines as the
  // real one will at this width, and the page below it does not move when the sentence arrives.
  return (
    <span role="status">
      <span className="sr-only">Loading the state of the test</span>
      <span aria-hidden className="bg-hair box-decoration-clone text-transparent select-none">
        {`19${NBSP}predictions locked, 19 scored, 9${NBSP}of${NBSP}27 trading${NBSP}days${NBSP}done.`}
      </span>
    </span>
  );
}

/**
 * `/live`: where the pre-registered test stands today, and proof that each prediction was locked first.
 *
 * While the first load is out, only the first figure (as its skeleton) is drawn, in a body one screen tall: the footer stays
 * below the fold, and everything else is added in one go when the data is in. Skeletons for every figure would each be a
 * guess at a height that depends on the width and on how many lines a computed title takes, and the guess moves the page when
 * it is wrong. Nothing on screen then moves when the data arrives (the budget is no layout shift).
 */
export function Live() {
  const live = useApiResource("live");
  const meta = useApiResource("meta");
  // Once the first load has settled (data, or a failure) the rest is shown for good. It is a latch, not a live reading of the
  // queries: the figures that mount next share these queries, and mounting one on a failed query asks again (TanStack Query
  // retries a failed query on mount), which would put the page back to "loading" and unmount them in a loop.
  const [settled, setSettled] = useState(false);
  if (!settled && !live.isPending && !meta.isPending) setSettled(true);
  return (
    <Page title="The live test" lead={<Lede />}>
      <div className={settled ? undefined : "min-h-dvh"}>
        <Plate>
          <LiveScoreboard />
        </Plate>
        {settled ? (
          <>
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
              delayed chains, prices from Tiingo, filing times from SEC EDGAR and the report calendar from Alpha Vantage. Each source, and
              how fresh it is, is on the <Link to="/health">data page</Link>.
            </p>
          </>
        ) : null}
      </div>
    </Page>
  );
}
