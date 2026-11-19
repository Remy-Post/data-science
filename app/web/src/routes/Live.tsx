import { useState } from "react";
import { Link } from "react-router";
import { useApiResource } from "../api";
import { LiveLedger, LiveRunningError, LiveScoreboard } from "../charts/loadersLive";
import { asOfPrefix, formatDay } from "../lib/format";
import { liveLede } from "../lib/liveStatus";
import { HeldText, Page, Plate, TextSkeleton } from "../ui";

import { ComingUp } from "./live/ComingUp";
import { HowToRead } from "./live/HowToRead";

/** A lede of the usual length, for the skeleton: it wraps onto as many lines as the real one will. */
const SKELETON_LEDE = `Predictions of how far Nasdaq\u2011100 stocks move on earnings day, each locked before its report. 19\u00A0of\u00A019 are scored after 9\u00A0of\u00A027 trading\u00A0days; it is too early to rank the three sources.`;

/**
 * The lede: the computed sentence, with the copy's day in front when the figures are not live. It waits for the live window too (so
 * the sentence never changes under the reader), shows a skeleton of the same shape meanwhile, and says so in one sentence when the reports
 * could not be loaded, which holds the skeleton's room so the page does not move. Inside a <p>, so it is made of spans.
 */
function Lede() {
  const live = useApiResource("live");
  const meta = useApiResource("meta");
  if (live.data && !meta.isPending) return <>{asOfPrefix(live.data.source, live.data.generatedAt) + liveLede(live.data.data, meta.data?.data ?? null)}</>;
  if (live.isError && !live.data) return <HeldText room={SKELETON_LEDE}>Where the test stands could not be loaded.</HeldText>;
  return <TextSkeleton label="Loading the state of the test" like={SKELETON_LEDE} />;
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
  // With nothing to show the body keeps its screen of height (the footer stays below the fold, as while it loaded), instead of shrinking to its errors.
  const failed = live.isError && !live.data;
  return (
    <Page title="The live test" lead={<Lede />}>
      <div className={settled && !failed ? undefined : "min-h-dvh"}>
        <Plate>
          <LiveScoreboard definitions="#how-to-read" />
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
              {live.data?.data.data_as_of ? `Data to ${formatDay(live.data.data.data_as_of)}. ` : ""}Scoring is provisional: the site shows display values, and the
              official scorer is separate. Option prices come from Cboe’s delayed chains, prices from Tiingo, filing times from SEC
              EDGAR and the report calendar from Alpha Vantage. The <Link to="/health">data page</Link> lists each source and how fresh it is.
            </p>
          </>
        ) : null}
      </div>
    </Page>
  );
}
