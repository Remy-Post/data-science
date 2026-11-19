import type { ReactNode } from "react";
import { Link } from "react-router";
import { useApiResource } from "../api";
import { useMinWidth } from "../charts/useMinWidth";
import { useMinuteClock } from "../lib/clock";
import { calendarDay, coverageLead, eventsLead, healthLede, priceDays, pricesLead, processedLead, sectionOf, snapshotsBehindJob, snapshotSummary, type Health as HealthPayload } from "../lib/healthView";
import { asOfPrefix, formatCount, formatDay, formatMoment, MISSING, NBSP, parseInstant } from "../lib/format";
import { jobsLead, jobStatuses, LATE_RULE, pipelineVerdict, scheduleText, triggerText, type JobStatus } from "../lib/pipeline";
import { ErrorState, HeldText, Page, RowHead, Section, TextSkeleton, TickerLink, type Column } from "../ui";
import { FactTable, stateClass } from "./health/tables";
import { Empty, PageTable, TableNote, TableSkeleton } from "./pageTables";

// The route is /health, not /data: Caddy serves the offline copy under /data/*, so app routes stay out of that prefix.

/**
 * A list of tickers: each links to its company page when the company list has it, and is plain text when it has not (a ticker without a page is
 * not sent to the not-found page). The links sit 16px apart with room between lines, so their 44 px targets do not cover one another.
 */
function TickerList({ tickers }: { tickers: readonly string[] }) {
  const companies = useApiResource("companies");
  const known = new Map(companies.data?.data.companies.map((c) => [c.ticker, c.company]) ?? []);
  return (
    <span className="flex max-w-measure-13 flex-wrap gap-x-4 gap-y-3 font-mono text-12 text-ink-3">
      {tickers.map((t) => (known.has(t) ? <TickerLink key={t} ticker={t} company={known.get(t)} className="text-12" /> : <span key={t}>{t}</span>))}
    </span>
  );
}
const TICKERS = (list: readonly string[]) => <TickerList tickers={list} />;
const STATE_WORD: Record<JobStatus["state"], string> = { late: "Late", skipped: "Skipped a run", "on time": "On time", "by hand": "By hand", unknown: "Not known" };

type Snapshot = HealthPayload["snapshots"][number];

function Jobs({ rows, wide }: { rows: JobStatus[]; wide: boolean }) {
  const ran = (s: JobStatus) => (s.lastRun ? formatMoment(s.lastRun) : `No run in the last 10${NBSP}days`);
  const due = (s: JobStatus) => (s.due ? formatMoment(s.due) : MISSING);
  const every = (s: JobStatus) => scheduleText(s.cron, s.state === "by hand" ? false : true) ?? "Schedule not known";
  const missed = (s: JobStatus) => (s.missed.length > 0 ? `Missed: ${s.missed.slice(-3).map((d) => formatMoment(d)).join("; ")}${s.missed.length > 3 ? `, and ${s.missed.length - 3} earlier` : ""}` : null);
  const columns: Column<JobStatus>[] = [
    {
      id: "job",
      header: "Job",
      cell: (s) => (
        <RowHead
          main={<span className="font-medium">{s.spec.name}</span>}
          sub={wide ? [s.spec.does, missed(s)] : [s.spec.does, every(s), s.due ? `Due ${due(s)}` : null, s.lastRun ? `Ran ${ran(s)}, ${s.age} ago` : ran(s), missed(s)]}
        />
      ),
    },
    ...(wide
      ? ([
          { id: "every", header: "Should run", wide: true, cell: (s) => every(s) },
          { id: "due", header: "Due", nowrap: true, cell: (s) => due(s) },
          { id: "ran", header: "Ran", nowrap: true, cell: (s) => <RowHead main={ran(s)} sub={[s.age ? `${s.age} ago` : null]} /> },
        ] satisfies Column<JobStatus>[])
      : []),
    { id: "state", header: "State", nowrap: true, cell: (s) => <span className={stateClass(s.state)}>{STATE_WORD[s.state]}</span> },
  ];
  return (
    <>
      <PageTable caption="Scheduled jobs: what each does, when it should run, when it was due, when it ran and whether it is late" columns={columns} rows={rows} rowKey={(s) => s.spec.key} />
      <TableNote>{LATE_RULE}</TableNote>
    </>
  );
}

function Snapshots({ runs, wide }: { runs: readonly Snapshot[]; wide: boolean }) {
  const [latest, earlier] = [runs.slice(0, 3), runs.slice(3)];
  const columns: Column<Snapshot>[] = [
    { id: "when", header: "Started", cell: (r) => <RowHead main={formatMoment(r.started_utc)} sub={wide ? [] : [triggerText(r.trigger)]} /> },
    { id: "ok", header: "Collected", kind: "num", wide: true, cell: (r) => `${formatCount(r.ok)} of ${formatCount(r.total)}` },
    ...(wide ? ([{ id: "trigger", header: "Trigger", nowrap: true, cell: (r) => triggerText(r.trigger) }] satisfies Column<Snapshot>[]) : []),
  ];
  return (
    <>
      <PageTable caption="The latest option snapshot runs" columns={columns} rows={latest} rowKey={(r) => r.run_id} />
      {earlier.length > 0 ? (
        <details className="mt-4">
          <summary className="inline-flex min-h-touch cursor-pointer list-none items-center rounded-control border border-control px-4 text-15 font-medium hover:bg-surface [&::-webkit-details-marker]:hidden">
            Earlier runs ({earlier.length})
          </summary>
          <div className="mt-4">
            <PageTable caption="Earlier option snapshot runs" columns={columns} rows={earlier} rowKey={(r) => r.run_id} />
          </div>
        </details>
      ) : null}
      <TableNote>Collected is the number of tickers whose option chain was recorded, of the tickers asked for.</TableNote>
    </>
  );
}

function Prices({ prices }: { prices: NonNullable<ReturnType<typeof sectionOf<"prices">>> }) {
  const days = priceDays(prices);
  const columns: Column<(typeof days)[number]>[] = [
    {
      id: "day",
      header: "Last day in the file",
      cell: (d) => (
        <RowHead
          main={<span className="font-medium">{formatDay(d.day)}</span>}
          sub={[d.newest ? "Newest market day" : null, d.stopped ? "No new price for weeks:" : null, d.behind.length > 0 ? TICKERS(d.behind) : null]}
        />
      ),
    },
    { id: "files", header: "Files", kind: "num", cell: (d) => formatCount(d.files) },
  ];
  return (
    <>
      <PageTable caption="Price files by the last day each one has" columns={columns} rows={days} rowKey={(d) => d.day} />
      <TableNote>The tickers under a day are the files that end there and are more than five trading days behind.</TableNote>
    </>
  );
}

function Histories({ av }: { av: NonNullable<ReturnType<typeof sectionOf<"alpha_vantage">>> }) {
  const calendar = calendarDay(av.newest_calendar);
  const missing = av.missing ?? [];
  return (
    <FactTable
      caption="Alpha Vantage earnings histories and the earnings calendar"
      facts={[
        { id: "have", label: "Histories in", value: `${formatCount(av.have)} of ${formatCount(av.universe)}` },
        { id: "missing", label: "Histories missing", value: missing.length === 0 ? "None" : formatCount(missing.length), sub: missing.length > 0 ? [TICKERS(missing)] : [] },
        {
          id: "calendar",
          label: "Newest calendar",
          value: calendar && "day" in calendar ? formatDay(calendar.day) : (calendar?.name ?? MISSING),
          sub: calendar && "day" in calendar ? [<span key="f" className="font-mono">{av.newest_calendar}</span>] : [],
        },
      ]}
    />
  );
}

function Processed({ processed }: { processed: NonNullable<ReturnType<typeof sectionOf<"processed">>> }) {
  const waiting = processed.stale_tickers ?? [];
  if (processed.table_present === false) {
    return <FactTable caption="Whether the processed table exists" facts={[{ id: "table", label: "Processed table", value: "Missing" }]} />;
  }
  return (
    <FactTable
      caption="Whether a rebuild of the processed data is flagged"
      facts={[
        { id: "needed", label: "Rebuild needed", value: processed.rebuild_needed ? "Yes" : "No" },
        { id: "waiting", label: "Tickers waiting", value: formatCount(waiting.length), sub: waiting.length > 0 ? [TICKERS(waiting)] : [] },
      ]}
    />
  );
}

function Sources({ rows, wide }: { rows: readonly HealthPayload["provenance"][number][]; wide: boolean }) {
  type Row = (typeof rows)[number];
  const moment = (r: Row) => (r.retrieved_at_utc ? formatMoment(r.retrieved_at_utc) : MISSING);
  const id = (r: Row) => <span className="font-mono">{r.dataset}</span>;
  const columns: Column<Row>[] = [
    // The plain-language source leads; the dataset's identifier is the second line.
    { id: "source", header: "Source", cell: (r) => <RowHead main={<span className="font-medium">{r.source ?? r.dataset}</span>} sub={wide ? [id(r)] : [id(r), `Retrieved ${moment(r)}`]} /> },
    { id: "rows", header: "Rows on file", kind: "num", wide: true, cell: (r) => (r.rows === null ? MISSING : formatCount(r.rows)) },
    { id: "files", header: "Files", kind: "num", wide: true, cell: (r) => formatCount(r.files) },
    ...(wide ? ([{ id: "retrieved", header: "Last retrieved", nowrap: true, cell: (r) => moment(r) }] satisfies Column<Row>[]) : []),
  ];
  return <PageTable caption="Where each dataset came from, how many rows it has and when it was last retrieved" columns={columns} rows={rows} rowKey={(r) => r.dataset} />;
}

function Events({ ev }: { ev: NonNullable<ReturnType<typeof sectionOf<"events">>> }) {
  const n = (v: number | null | undefined) => (typeof v === "number" ? formatCount(v) : MISSING);
  return (
    <FactTable
      caption="Filings, events and companies on file"
      facts={[
        { id: "filings", label: "SEC filings", value: n(ev.filings) },
        { id: "events", label: "Earnings events", value: n(ev.events) },
        { id: "companies", label: "Companies", value: n(ev.companies) },
      ]}
    />
  );
}

type SectionSpec = { id: string; title: string; lead?: ReactNode; body: ReactNode };

/** A lede of the usual length, for the skeleton and for the room a failed load keeps. */
const LEDE_LIKE = "Where the numbers come from and how fresh they are. The newest run of each scheduled job is on time; the processed tables need a rebuild.";

/** The lede: what the page is, then the verdict; a skeleton the shape of it while loading; nothing when the data did not load. */
function Lede({ now }: { now: Date | null }) {
  const health = useApiResource("health");
  if (health.data && now) {
    const jobs = sectionOf(health.data.data, "jobs");
    const processed = sectionOf(health.data.data, "processed");
    const text = healthLede(pipelineVerdict(jobStatuses(jobs, sectionOf(health.data.data, "snapshots") ?? [], now)), processed);
    return <>{asOfPrefix(health.data.source, health.data.generatedAt) + text}</>;
  }
  if (health.isError && !health.data) return <HeldText room={LEDE_LIKE}>Where the numbers come from and how fresh they are.</HeldText>;
  return <TextSkeleton label="Loading the state of the pipeline" like={LEDE_LIKE} />;
}

/** `/health`, nav label "Data": can the numbers be trusted today? Tables only; each has a sentence above it that says what it shows. */
export function Health() {
  const health = useApiResource("health");
  const wide = useMinWidth(768);
  const clock = useMinuteClock();
  const data = health.data?.data;
  // Judged at the moment the payload was built, so an offline copy reads as it was then, not as the clock says now.
  const now = health.data ? (parseInstant(health.data.generatedAt) ?? new Date(clock)) : null;

  let body: ReactNode;
  if (health.isError && !data) {
    body = (
      // Inside the one-screen block the loading state had, so the footer stays below the fold and nothing moves when the failure arrives.
      <div className="min-h-dvh">
        <ErrorState title="Could not load the state of the pipeline." onRetry={() => void health.refetch()} className="mt-8 max-w-chart">
          {health.error.kind === "malformed" ? "The data could not be read." : "The live API did not answer and there is no usable offline copy."}
        </ErrorState>
      </div>
    );
  } else if (data && now) {
    const jobs = sectionOf(data, "jobs");
    const snapshots = sectionOf(data, "snapshots");
    const statuses = jobStatuses(jobs, snapshots ?? [], now);
    const prices = sectionOf(data, "prices");
    const days = prices ? priceDays(prices) : [];
    const av = sectionOf(data, "alpha_vantage");
    const processed = sectionOf(data, "processed");
    const provenance = sectionOf(data, "provenance");
    const events = sectionOf(data, "events");
    const optionsJob = statuses.find((s) => s.spec.key === "options-snapshot");
    const behind = snapshots && snapshots.length > 0 && snapshotsBehindJob(snapshots[0]?.started_utc, optionsJob?.lastRun ?? null);
    const agreement = events ? eventsLead(events.timing_agree_rate) : null;
    const sections: SectionSpec[] = [
      {
        id: "jobs",
        title: "Scheduled jobs",
        lead: jobs ? jobsLead(statuses, now) : undefined,
        body: jobs ? <Jobs rows={statuses} wide={wide} /> : <Empty title="No job record is on file." />,
      },
      {
        id: "snapshots",
        title: "Option snapshots",
        lead:
          snapshots && snapshots.length > 0
            ? `${snapshotSummary(snapshots)}${behind ? ` The newest run listed started ${formatMoment(snapshots[0]?.started_utc)}, before the job’s last run (${formatMoment(optionsJob?.lastRun)}): the data on this page was built before that run.` : ""}`
            : undefined,
        body: snapshots && snapshots.length > 0 ? <Snapshots runs={snapshots} wide={wide} /> : <Empty title="No option snapshot runs are on record." />,
      },
      {
        id: "prices",
        title: "Prices",
        lead: prices && days.length > 0 ? pricesLead(prices) : undefined,
        body: prices && days.length > 0 ? <Prices prices={prices} /> : <Empty title="No price files are on record." />,
      },
      {
        id: "histories",
        title: "Earnings histories and calendar",
        lead: av ? coverageLead(av) : undefined,
        body: av ? <Histories av={av} /> : <Empty title="No earnings history coverage is on record." />,
      },
      {
        id: "processed",
        title: "Processed data",
        lead: processed ? processedLead(processed) : undefined,
        body: processed ? <Processed processed={processed} /> : <Empty title="No record of the processed data is on file." />,
      },
      {
        id: "sources",
        title: "Sources",
        lead: provenance && provenance.length > 0 ? "Each dataset the numbers are built from, where it came from and when it was last retrieved." : undefined,
        body: provenance && provenance.length > 0 ? <Sources rows={provenance} wide={wide} /> : <Empty title="No source record is on file." />,
      },
      {
        id: "events",
        title: "Events on file",
        lead: agreement ?? undefined,
        body: events ? <Events ev={events} /> : <Empty title="No event counts are on file." />,
      },
    ];
    body = (
      <>
        {sections.map((s, i) => (
          <Section key={s.id} title={s.title} lead={s.lead} className={i === 0 ? "mt-8" : "mt-18"}>
            {s.body}
          </Section>
        ))}
      </>
    );
  } else {
    // While the first load is out, only the first section is drawn (as its skeleton), in a body one screen tall: the footer stays
    // below the fold and the rest is added in one go when the data is in, so nothing on screen moves (see Live.tsx).
    body = (
      <div className="min-h-dvh">
        <Section title="Scheduled jobs" className="mt-8">
          <TableSkeleton rows={3} label="Loading scheduled jobs" />
        </Section>
      </div>
    );
  }

  return (
    <Page title="Data" lead={<Lede now={now} />}>
      {body}
      <p className="mt-18 max-w-measure-15 text-15 text-pretty text-ink-2">
        To run a job by hand, use the token-protected runner on the <Link to="/runs">runs page</Link>.
      </p>
    </Page>
  );
}
