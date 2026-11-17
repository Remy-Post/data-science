import type { ReactNode } from "react";
import { Link } from "react-router";
import { useApiResource } from "../api";
import { useMinWidth } from "../charts/useMinWidth";
import { useMinuteClock } from "../lib/clock";
import { agreementText, calendarDay, coverageLead, priceDays, pricesLead, processedLead, sectionOf, type Health as HealthPayload } from "../lib/healthView";
import { formatCount, formatDay, formatMoment, MISSING, NBSP, parseInstant } from "../lib/format";
import { GRACE_HOURS, jobStatuses, pipelineVerdict, scheduleText, triggerText, type JobStatus } from "../lib/pipeline";
import { ErrorState, Page, RowHead, Section, type Column } from "../ui";
import { FactTable, stateClass } from "./health/tables";
import { Empty, PageTable, TableNote, TableSkeleton } from "./pageTables";

// The route is /health, not /data: Caddy serves the offline copy under /data/*, so app routes stay out of that prefix.

const TICKERS = (list: readonly string[]) => <span className="block max-w-measure-13 font-mono text-12 text-ink-3">{list.join(", ")}</span>;
const stateWord = (s: JobStatus) => (s.state === "late" ? "Late" : s.state === "on time" ? "On time" : "By hand");

function Jobs({ health, now, wide }: { health: HealthPayload; now: Date; wide: boolean }) {
  const jobs = sectionOf(health, "jobs");
  if (!jobs) return <Empty title="No job record is on file." />;
  const rows = jobStatuses(jobs, now);
  const lastRan = (s: JobStatus) => (s.lastRun ? formatMoment(s.lastRun) : `No run in the last 10${NBSP}days`);
  const ago = (s: JobStatus) => (s.age ? `${s.age} ago` : null);
  const columns: Column<JobStatus>[] = [
    {
      id: "job",
      header: "Job",
      cell: (s) => <RowHead main={<span className="font-medium">{s.spec.name}</span>} sub={wide ? [s.spec.does] : [s.spec.does, (s.lastRun ? `Last ran ${lastRan(s)}` : lastRan(s)), scheduleText(s.spec.slots)]} />,
    },
    ...(wide
      ? ([
          { id: "last", header: "Last ran", nowrap: true, cell: (s) => <RowHead main={lastRan(s)} sub={[ago(s)]} /> },
          { id: "every", header: "Should run", wide: true, cell: (s) => scheduleText(s.spec.slots) },
        ] satisfies Column<JobStatus>[])
      : []),
    { id: "state", header: "State", nowrap: true, cell: (s) => <span className={stateClass(s.state === "late")}>{stateWord(s)}</span> },
  ];
  return (
    <>
      <PageTable caption="Scheduled jobs: what each does, when it last ran, when it should run and whether it is late" columns={columns} rows={rows} rowKey={(s) => s.spec.key} />
      <TableNote>
        A scheduled job is late when it has not committed since its latest start, once that start is more than {GRACE_HOURS} hours old. GitHub often starts
        runs hours late (up to seven so far), hence the allowance. No commit in the last 10 days counts as late, and a job run only by hand is never late.
        A run that finds nothing new makes no commit, so it looks late. Judged {formatMoment(now)}, when this was built.
      </TableNote>
    </>
  );
}

function Snapshots({ health, wide }: { health: HealthPayload; wide: boolean }) {
  const runs = sectionOf(health, "snapshots");
  if (!runs || runs.length === 0) return <Empty title="No option snapshot runs are on record." />;
  const columns: Column<HealthPayload["snapshots"][number]>[] = [
    { id: "when", header: "Started", cell: (r) => <RowHead main={formatMoment(r.started_utc)} sub={wide ? [] : [triggerText(r.trigger)]} /> },
    { id: "ok", header: "Collected", kind: "num", wide: true, cell: (r) => `${formatCount(r.ok)} of ${formatCount(r.total)}` },
    ...(wide ? ([{ id: "trigger", header: "Trigger", nowrap: true, cell: (r) => triggerText(r.trigger) }] satisfies Column<HealthPayload["snapshots"][number]>[]) : []),
  ];
  return (
    <>
      <PageTable caption="The last option snapshot runs" columns={columns} rows={runs} rowKey={(r) => r.run_id} />
      <TableNote>Collected is the number of tickers whose option chain was recorded, of the tickers asked for.</TableNote>
    </>
  );
}

function Prices({ health }: { health: HealthPayload }) {
  const prices = sectionOf(health, "prices");
  const days = prices ? priceDays(prices) : [];
  if (!prices || days.length === 0) return <Empty title="No price files are on record." />;
  const columns: Column<(typeof days)[number]>[] = [
    {
      id: "day",
      header: "Last day in the file",
      cell: (d) => <RowHead main={<span className="font-medium">{formatDay(d.day)}</span>} sub={[d.newest ? "Newest market day" : null, d.behind.length > 0 ? TICKERS(d.behind) : null]} />,
    },
    { id: "files", header: "Files", kind: "num", cell: (d) => formatCount(d.files) },
  ];
  return (
    <>
      <p className="mb-6 max-w-measure-15 text-15 text-pretty text-ink-2">{pricesLead(prices)}</p>
      <PageTable caption="Price files by the last day each one has" columns={columns} rows={days} rowKey={(d) => d.day} />
      <TableNote>
        The tickers under a day are the files that end there and are more than five sessions behind. The daily job refreshes prices only for companies
        reporting around now and for two index funds, so most files end earlier by design.
      </TableNote>
    </>
  );
}

function Histories({ health }: { health: HealthPayload }) {
  const av = sectionOf(health, "alpha_vantage");
  if (!av) return <Empty title="No earnings history coverage is on record." />;
  const calendar = calendarDay(av.newest_calendar);
  const missing = av.missing ?? [];
  return (
    <>
      <p className="mb-6 max-w-measure-15 text-15 text-pretty text-ink-2">{coverageLead(av)}</p>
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
    </>
  );
}

function Processed({ health }: { health: HealthPayload }) {
  const processed = sectionOf(health, "processed");
  if (!processed) return <Empty title="No record of the processed data is on file." />;
  const waiting = processed.stale_tickers ?? [];
  return (
    <>
      <p className="mb-6 max-w-measure-15 text-15 text-pretty text-ink-2">{processedLead(processed)}</p>
      <FactTable
        caption="Whether the processed data needs a rebuild"
        facts={[
          { id: "needed", label: "Rebuild needed", value: processed.rebuild_needed ? "Yes" : "No" },
          { id: "waiting", label: "Tickers waiting", value: formatCount(waiting.length), sub: waiting.length > 0 ? [TICKERS(waiting)] : [] },
        ]}
      />
    </>
  );
}

function Sources({ health, wide }: { health: HealthPayload; wide: boolean }) {
  const rows = sectionOf(health, "provenance");
  if (!rows || rows.length === 0) return <Empty title="No source record is on file." />;
  type Row = HealthPayload["provenance"][number];
  const moment = (r: Row) => (r.retrieved_at_utc ? formatMoment(r.retrieved_at_utc) : MISSING);
  const columns: Column<Row>[] = [
    {
      id: "dataset",
      header: "Dataset",
      kind: "id",
      cell: (r) => <RowHead mono main={r.dataset} sub={wide ? [] : [r.source ?? null, `Retrieved ${moment(r)}`]} />,
    },
    ...(wide ? ([{ id: "source", header: "Source", wide: true, cell: (r) => r.source ?? MISSING }] satisfies Column<Row>[]) : []),
    { id: "rows", header: "Rows", kind: "num", wide: true, cell: (r) => (r.rows === null ? MISSING : formatCount(r.rows)) },
    ...(wide ? ([{ id: "retrieved", header: "Last retrieved", nowrap: true, cell: (r) => moment(r) }] satisfies Column<Row>[]) : []),
  ];
  return <PageTable caption="Where each dataset came from, how many rows it has and when it was last retrieved" columns={columns} rows={rows} rowKey={(r) => r.dataset} />;
}

function Events({ health }: { health: HealthPayload }) {
  const ev = sectionOf(health, "events");
  if (!ev) return <Empty title="No event counts are on file." />;
  const n = (v: number | null | undefined) => (typeof v === "number" ? formatCount(v) : MISSING);
  return (
    <FactTable
      caption="Filings, events and companies on file"
      facts={[
        { id: "filings", label: "SEC filings", value: n(ev.filings) },
        { id: "events", label: "Earnings events", value: n(ev.events) },
        { id: "companies", label: "Companies", value: n(ev.companies) },
        { id: "agree", label: "Events where the SEC and Alpha Vantage name the same reaction day", value: agreementText(ev.timing_agree_rate) ?? MISSING },
      ]}
    />
  );
}

const SECTIONS = [
  { id: "jobs", title: "Scheduled jobs", rows: 3 },
  { id: "snapshots", title: "Option snapshots", rows: 12 },
  { id: "prices", title: "Prices", rows: 8 },
  { id: "histories", title: "Earnings histories and calendar", rows: 3 },
  { id: "processed", title: "Processed data", rows: 2 },
  { id: "sources", title: "Sources", rows: 10 },
  { id: "events", title: "Events on file", rows: 4 },
] as const;

/** The verdict under the title: computed from the jobs, a skeleton of two lines while loading, nothing when the data did not load. */
function Verdict({ now }: { now: Date | null }) {
  const health = useApiResource("health");
  if (health.data && now) {
    // With no job record there is nothing to judge: the jobs section says so, and the lede is left out.
    const jobs = sectionOf(health.data.data, "jobs");
    return jobs ? <>{pipelineVerdict(jobStatuses(jobs, now))}</> : null;
  }
  if (health.isError && !health.data) return null;
  return (
    <span role="status">
      <span className="sr-only">Loading the state of the pipeline</span>
      <span aria-hidden className="bg-hair box-decoration-clone text-transparent select-none">
        Collection is on schedule.
      </span>
    </span>
  );
}

/** `/health`, nav label "Data": can the numbers be trusted today? Tables only. */
export function Health() {
  const health = useApiResource("health");
  const wide = useMinWidth(768);
  const clock = useMinuteClock();
  const data = health.data?.data;
  // Judged at the moment the payload was built, so an offline copy reads as it was then, not as the clock says now.
  const now = health.data ? (parseInstant(health.data.generatedAt) ?? new Date(clock)) : null;

  let body;
  if (health.isError && !data) {
    body = (
      <ErrorState title="Could not load the state of the pipeline." onRetry={() => void health.refetch()} className="mt-8 max-w-chart">
        {health.error.kind === "malformed" ? "The data could not be read." : "The live API did not answer and there is no usable offline copy."}
      </ErrorState>
    );
  } else {
    const content: Record<(typeof SECTIONS)[number]["id"], ReactNode> | null =
      data && now
        ? {
            jobs: <Jobs health={data} now={now} wide={wide} />,
            snapshots: <Snapshots health={data} wide={wide} />,
            prices: <Prices health={data} />,
            histories: <Histories health={data} />,
            processed: <Processed health={data} />,
            sources: <Sources health={data} wide={wide} />,
            events: <Events health={data} />,
          }
        : null;
    // While the first load is out, only the first section is drawn (as its skeleton), in a body one screen tall: the footer stays
    // below the fold and the rest is added in one go when the data is in, so nothing on screen moves (see Live.tsx).
    body = content ? (
      <>
        {SECTIONS.map((s, i) => (
          <Section key={s.id} title={s.title} className={i === 0 ? "mt-8" : "mt-18"}>
            {content[s.id]}
          </Section>
        ))}
        <p className="mt-18 max-w-measure-15 text-15 text-pretty text-ink-2">
          To run a job by hand, use the token-protected runner on the <Link to="/runs">runs page</Link>.
        </p>
      </>
    ) : (
      <div className="min-h-dvh">
        <Section title={SECTIONS[0].title} className="mt-8">
          <TableSkeleton rows={SECTIONS[0].rows} label={`Loading ${SECTIONS[0].title.toLowerCase()}`} />
        </Section>
      </div>
    );
  }

  return (
    <Page title="Data" lead={<Verdict now={now} />}>
      {body}
    </Page>
  );
}
