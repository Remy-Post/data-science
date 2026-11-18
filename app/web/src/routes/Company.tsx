import { Navigate, useLocation, useParams } from "react-router";
import { useApiResource } from "../api";
import { GapPaths, ImpliedHistory } from "../charts";
import { figureState } from "../charts/parts";
import { GapPathsSkeleton } from "../charts/skeletons";
import { useMinuteClock } from "../lib/clock";
import { companyName, plainCompanyName } from "../lib/companyName";
import { companyLede, liveTestView, neighbours, possessive } from "../lib/companyView";
import { asOfPrefix } from "../lib/format";
import { Page, TextSkeleton, companyPath } from "../ui";
import { NotFound } from "./NotFound";
import { LiveTest } from "./company/LiveTest";
import { Neighbours } from "./company/Neighbours";
import { PastReports } from "./company/PastReports";

const TICKER = /^[A-Za-z]{1,5}([.-][A-Za-z])?$/;

/** A lede of the usual length, for the skeleton: it wraps onto as many lines as the real one will. */
const SKELETON_LEDE = "Cisco Systems’ last eight reports moved it 6.9% at the median, from 1.2% to 13.4%.";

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

  if (list.data && row === undefined) return <NotFound />;

  const data = company.data;
  const rawName = row?.company ?? data?.data.company ?? "";
  const name = companyName(rawName);
  const plain = plainCompanyName(rawName) || symbol;
  const title = name ? <Title name={name} symbol={symbol} /> : <span className="font-mono tracking-normal">{symbol}</span>;
  const documentTitle = name ? `${name} (${symbol})` : symbol;

  // The first load: the title, the lede and the first figure as skeletons, in a body one screen tall, so the footer stays below the fold
  // and nothing moves when the data arrives. A failure is one error state in place of the figures.
  const early = figureState([company], <GapPathsSkeleton />, `${rawName ? possessive(plain) : "this company’s"} earnings days`);
  if (!data) {
    return (
      <Page title={title} documentTitle={documentTitle} lead={company.isError ? undefined : <TextSkeleton label="Loading the company" like={SKELETON_LEDE} />}>
        <div className={company.isError ? undefined : "min-h-dvh"}>
          <div className="mt-8">{early}</div>
        </div>
      </Page>
    );
  }

  const payload = data.data;
  const view = liveTestView(payload, plain, now, data.source === "live");
  const around = list.data ? neighbours(list.data.data.companies, symbol) : null;
  return (
    <Page title={title} documentTitle={documentTitle} lead={asOfPrefix(data.source, data.generatedAt) + companyLede(plain, payload.events)}>
      <div className="mt-8 grid gap-18">
        {view ? <LiveTest view={view} sessions={meta.data?.data.live_window.session_dates ?? []} sessionsPending={meta.isPending} /> : null}
        {payload.events.length > 0 ? (
          <GapPaths company={payload.company} days={payload.price_paths.days} paths={payload.price_paths.paths} asOf={payload.data_as_of} />
        ) : null}
        {payload.implied_history ? <ImpliedHistory company={payload} /> : null}
        {payload.events.length > 0 ? <PastReports events={payload.events} /> : null}
        <Neighbours previous={around?.previous ?? null} next={around?.next ?? null} />
      </div>
    </Page>
  );
}
