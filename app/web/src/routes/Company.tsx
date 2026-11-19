import { Link, Navigate, useLocation, useParams } from "react-router";
import { useApiResource } from "../api";
import { GapPaths } from "../charts/GapPath";
import { ImpliedHistory } from "../charts/ImpliedHistory";
import { figureState } from "../charts/parts";
import { GapPathsSkeleton } from "../charts/skeletons";
import { useCurrentYear, useMinuteClock } from "../lib/clock";
import { companyName, plainCompanyName } from "../lib/companyName";
import { companyLede, liveTestView, neighbours, possessive } from "../lib/companyView";
import { asOfPrefix, formatDayYear } from "../lib/format";
import { Page, TextSkeleton, companyPath } from "../ui";
import { NotFound } from "./NotFound";
import { LiveTest } from "./company/LiveTest";
import { Neighbours } from "./company/Neighbours";
import { PastReports } from "./company/PastReports";

const TICKER = /^[A-Za-z]{1,5}([.-][A-Za-z])?$/;

/** A lede of the usual length, for the skeleton: it wraps onto as many lines as the real one will. */
const SKELETON_LEDE = `Cisco Systems has 88 earnings reports on file since 2004. The largest moved the stock −12.3% on ${formatDayYear("2021-02-12")}.`;

/**
 * The company's name as the page title, with its ticker beside it in the mono face at body size (a ticker is not the title). The
 * ticker is bound to the name's last word, so a name that wraps never leaves the ticker alone on a line.
 */
function Title({ name, symbol }: { name: string; symbol: string }) {
  const ticker = <span className="ml-1 font-mono text-17 font-medium tracking-normal text-ink-2">{symbol}</span>;
  const cut = name.lastIndexOf(" ");
  return cut === -1 ? (
    <span className="whitespace-nowrap">
      {name} {ticker}
    </span>
  ) : (
    <>
      {name.slice(0, cut + 1)}
      <span className="whitespace-nowrap">
        {name.slice(cut + 1)} {ticker}
      </span>
    </>
  );
}

/**
 * `/company/:ticker`: everything about one company's earnings days. The ticker is case-insensitive in the address and made
 * upper case; one that is not a company in the list is the not-found page.
 */
export function Company() {
  const { ticker = "" } = useParams();
  const { search, hash } = useLocation();
  if (!TICKER.test(ticker)) return <NotFound />;
  const symbol = ticker.toUpperCase();
  if (ticker !== symbol) return <Navigate to={{ pathname: companyPath(symbol), search, hash }} replace />;
  return <CompanyPage symbol={symbol} />;
}

function CompanyPage({ symbol }: { symbol: string }) {
  const list = useApiResource("companies");
  const meta = useApiResource("meta");
  const row = list.data?.data.companies.find((c) => c.ticker === symbol);
  // The company's own payload is asked for once the list says the ticker exists (so an unknown one never asks for a file that is not
  // there), or straight away when the list could not be loaded at all (then the payload itself decides).
  const company = useApiResource(`companies/${symbol}`, list.data ? row !== undefined : list.isError);
  const now = new Date(useMinuteClock());
  const year = useCurrentYear();

  // Not a company: the list says so, or (when the list could not be loaded) the company's own lookup ended in a 404 after both the API and the
  // copy were asked. Any other failure is a failed load, not a missing page. The one-screen block is the loading state's, so nothing moves.
  const notFound = list.data ? row === undefined : company.error?.status === 404;
  if (notFound) {
    return (
      <NotFound
        title={
          <>
            No company with the ticker <span className="font-mono tracking-normal">{symbol}</span>.
          </>
        }
        lead={
          <>
            A company page shows one Nasdaq{"\u2011"}100 company’s earnings-day moves and its place in the live test. Go back to the <Link to="/live">live test</Link> to find one.
          </>
        }
      >
        <div key="missing" className="min-h-dvh" />
      </NotFound>
    );
  }

  const data = company.data;
  const rawName = row?.company ?? data?.data.company ?? "";
  const name = companyName(rawName);
  const plain = plainCompanyName(rawName) || symbol;
  const title = name ? <Title name={name} symbol={symbol} /> : <span className="font-mono tracking-normal">{symbol}</span>;
  const documentTitle = name ? `${name} (${symbol})` : symbol;

  // The first load, in two steps, so nothing the reader is looking at moves. Until the list answers, the title is the ticker alone and
  // nothing is drawn under it: the list says whether the company exists (an unknown ticker is the not-found page) and gives its name,
  // and anything drawn before then would be pushed down when the name wraps onto a second line. Then the lede and the first figure
  // are skeletons, in a body one screen tall so the footer stays below the fold. A failure is one error state in place of the figures.
  if (!data) {
    const waiting = !list.data && !list.isError;
    const failed = company.isError;
    const skeleton = row?.n_events === 0 ? <p role="status" className="sr-only">Loading the company</p> : figureState([company], <GapPathsSkeleton />, `${rawName ? possessive(plain) : "this company’s"} earnings days`);
    return (
      <Page size="name" title={title} documentTitle={documentTitle} lead={waiting || failed ? undefined : <TextSkeleton label="Loading the company" like={SKELETON_LEDE} />}>
        {/* A different key for each step: a box that stays mounted while the header above it grows would count as moving. */}
        {waiting ? (
          <div key="waiting" className="min-h-dvh">
            <p role="status" className="sr-only">
              Loading the company
            </p>
          </div>
        ) : (
          <div key="loading" className={failed ? "mt-8" : "mt-8 min-h-dvh"}>
            {skeleton}
          </div>
        )}
      </Page>
    );
  }

  const payload = data.data;
  const view = liveTestView(payload, plain, now, data.source === "live", year);
  const around = list.data ? neighbours(list.data.data.companies, symbol) : null;
  return (
    <Page size="name" title={title} documentTitle={documentTitle} lead={asOfPrefix(data.source, data.generatedAt) + companyLede(plain, payload.events, payload.live)}>
      <div key="loaded" className="mt-8 grid gap-18">
        {view ? <LiveTest view={view} sessions={meta.data?.data.live_window.session_dates ?? []} sessionsPending={meta.isPending} /> : null}
        {payload.events.length > 0 ? (
          <GapPaths company={payload.company} days={payload.price_paths.days} paths={payload.price_paths.paths} asOf={payload.data_as_of} />
        ) : null}
        {payload.implied_history ? <ImpliedHistory company={payload} /> : null}
        {payload.events.length > 0 ? <PastReports events={payload.events} live={view?.reports ?? payload.live} /> : null}
        <Neighbours previous={around?.previous ?? null} next={around?.next ?? null} />
      </div>
    </Page>
  );
}
