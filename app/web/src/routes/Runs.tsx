import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cancelRun, loadJobs, startRun, type JobInfo, type RunInfo, type RunStatus } from "../api/runs";
import { useMinWidth } from "../charts/useMinWidth";
import { formatFixed, formatMoment, parseInstant } from "../lib/format";
import { runToken, useRunToken } from "../lib/runToken";
import { Link } from "react-router";
import { Button, ErrorState, Page, RowHead, Section, type Column } from "../ui";
import { Empty, PageTable, TableNote, TableSkeleton } from "./pageTables";
import { RunToken } from "./runs/RunToken";
import { useRunOutput } from "./runs/useRunOutput";

const JOBS_KEY = ["runs", "jobs"] as const;

/** "0:42", "1:05:09": how long a run has taken. */
export function elapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

const STATUS_WORD: Record<RunStatus, string> = { running: "Running", ok: "Finished", failed: "Failed", cancelled: "Cancelled", "timed out": "Timed out" };
const statusClass = (s: RunStatus) => (s === "failed" || s === "timed out" ? "font-semibold text-alert" : s === "ok" || s === "running" ? "font-medium text-ink" : "text-ink-2");

/**
 * What a job does, without the command the API's text sometimes starts with ("python -m pytest -q. Reads the repository..."): the
 * command is shown once, on its own line. Whatever else the text says is left as it is.
 */
export function describeJob(about: string): string {
  const stripped = about.replace(/^python -m [\w.]+(?: -{1,2}[\w-]+(?: \d+)?)*[.:]\s+/, "");
  return stripped === about ? about : stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

/** The exit code of a run that finished by itself; a dash for one that was stopped or timed out (its code, a signal number, says nothing to a reader). */
const exitText = (run: Pick<RunInfo, "status" | "exit_code">): string => (run.exit_code === null || run.status === "cancelled" || run.status === "timed out" ? "–" : formatFixed(run.exit_code, 0));

/** How long a run has taken, ticking once a second while it runs and frozen at its end time after. */
function useElapsed(run: RunInfo | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  const running = run?.status === "running";
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [running]);
  const start = parseInstant(run?.started_utc);
  if (!run || !start) return null;
  const end = run.ended_utc ? (parseInstant(run.ended_utc)?.getTime() ?? now) : now;
  return elapsed((end - start.getTime()) / 1000);
}

/**
 * A job: its title, what it does, its command (it wraps between arguments, never inside one: a broken "--dry-run" cannot
 * be copied), and, on a phone, its Run button underneath (beside it there is no room for the command).
 */
function JobCell({ job, run }: { job: JobInfo; run?: ReactNode }) {
  return (
    <span className="block">
      <span className="block font-medium">{job.title}</span>
      <span className="mt-1 block max-w-measure-13 text-13 text-ink-2">{describeJob(job.about)}</span>
      <code className="mt-1 block max-w-measure-13 font-mono text-12 text-ink-3">
        {job.command.split(" ").map((part, i) => (
          <Fragment key={i}>
            {i > 0 ? " " : null}
            <span className="whitespace-nowrap">{part}</span>
          </Fragment>
        ))}
      </code>
      {run ? <span className="mt-3 block">{run}</span> : null}
    </span>
  );
}

/** `/runs`: the operator's job runner, parity with the first version. Not in the main nav; linked from the data page. */
export function Runs() {
  const client = useQueryClient();
  const jobs = useQuery({ queryKey: JOBS_KEY, queryFn: ({ signal }) => loadJobs(signal) });
  const token = useRunToken();
  const wide = useMinWidth(768);
  const [notice, setNotice] = useState<string | null>(null);

  const output = useRunOutput({
    // However the stream ends, ask the server what became of the run: a stream that dropped never learned that it finished.
    onEnded: () => void client.invalidateQueries({ queryKey: JOBS_KEY }),
    onLost: () => void client.invalidateQueries({ queryKey: JOBS_KEY }),
    onRefused: () => {
      runToken.clear();
    },
  });
  const loaded = jobs.data;
  const available = loaded !== undefined && !loaded.fromCopy && loaded.data.runs_enabled;
  const unlocked = available && token !== null;
  const recent = useMemo(() => loaded?.data.runs ?? [], [loaded]);
  const busy = output.active?.status === "running" || recent.some((r) => r.status === "running");
  const clock = useElapsed(output.active);
  const pane = useRef<HTMLPreElement>(null);

  // Pick up a run that is already going (another tab, a reload) once the page is unlocked.
  const picked = useRef(false);
  useEffect(() => {
    if (token === null) {
      picked.current = false;
      return;
    }
    if (!unlocked || picked.current) return;
    const going = recent.find((r) => r.status === "running");
    if (going) {
      picked.current = true;
      output.attach(going, token);
    }
  }, [unlocked, recent, token, output]);

  // Locking stops the stream and drops the token it was given: nothing keeps arriving under a page that says it is locked.
  const hadToken = useRef(false);
  const { stop: stopStream } = output;
  useEffect(() => {
    if (token === null && hadToken.current) stopStream("Locked: the output stopped.");
    hadToken.current = token !== null;
  }, [token, stopStream]);

  // The jobs list is the server's word: a run it lists as finished is finished, whatever this page last heard of it.
  const { active: followed, settle } = output;
  useEffect(() => {
    const listed = followed ? recent.find((r) => r.id === followed.id) : undefined;
    if (followed?.status === "running" && listed && listed.status !== "running") settle(listed);
  }, [followed, recent, settle]);

  // Smooth only when the reader has not asked for less motion. (jsdom has neither matchMedia nor scrollIntoView.)
  const bringIntoView = (el: HTMLElement) => {
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  };

  // Follow the end of the output unless the reader has scrolled up. The log is brought into view while it is one line tall; when the first
  // lines arrive it grows, so it is brought into view once more (the scroll only: focus is already on it). Not if the reader has scrolled
  // the log, or the page away from it: a page the reader moved is never pulled back. Either way that moment is over once the first lines are in.
  const following = useRef(true);
  const reveal = useRef(false);
  useEffect(() => {
    const el = pane.current;
    if (!el) return;
    if (following.current) el.scrollTop = el.scrollHeight;
    if (reveal.current && output.lines.length > 0) {
      reveal.current = false;
      const box = el.getBoundingClientRect();
      if (following.current && box.bottom > 0 && box.top < window.innerHeight) bringIntoView(el);
    }
  }, [output.lines]);

  // Pressing a control can turn it off, and a focused control that is turned off drops focus to the page (WCAG 2.4.3): a run that starts
  // turns every Run button off, a "busy" answer does too once the job list says a job is running, and a refused token locks the page.
  // So focus moves to what the press led to: the run's log (started, or opened with "View output"), the notice that says another job is
  // running, or the token field. Each is drawn in a later commit than the press, so the request is kept until its element is there.
  // The log stays aria-live="off" (the status line announces); the notice is a status that can take focus but is not a tab stop.
  const [focusRequest, setFocusRequest] = useState<{ to: "log" | "notice" | "token"; n: number } | null>(null);
  const requestFocus = (to: "log" | "notice" | "token") => {
    setFocusRequest((r) => ({ to, n: (r?.n ?? 0) + 1 }));
  };
  const noticeRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!focusRequest) return;
    const el = focusRequest.to === "log" ? pane.current : focusRequest.to === "notice" ? noticeRef.current : document.getElementById("run-token");
    if (!el) return;
    el.focus({ preventScroll: focusRequest.to === "log" });
    if (focusRequest.to === "log") {
      reveal.current = true;
      bringIntoView(el);
    }
    setFocusRequest(null);
  }, [focusRequest, token, notice, output.active]);

  const view = (run: RunInfo) => {
    if (token === null) return;
    following.current = true;
    output.attach(run, token);
    requestFocus("log");
  };

  const start = async (job: JobInfo) => {
    if (token === null) return;
    setNotice(null);
    const result = await startRun(job.id, token);
    if (result.kind === "started") {
      following.current = true;
      output.attach(result.run, token);
      requestFocus("log");
      void client.invalidateQueries({ queryKey: JOBS_KEY });
    } else if (result.kind === "busy") {
      setNotice(`Another job is running: ${result.message}`);
      requestFocus("notice");
      void client.invalidateQueries({ queryKey: JOBS_KEY });
    } else if (result.kind === "unauthorized") {
      runToken.clear();
      setNotice("The server refused the token. Enter it again.");
      requestFocus("token");
    } else if (result.kind === "disabled") {
      // The token is not at fault: runs are turned off on the server.
      setNotice("Runs are turned off on this server: it has no run token set.");
    } else if (result.kind === "limited") {
      setNotice("Too many attempts. Try again later.");
    } else {
      setNotice(result.message);
    }
  };

  const cancel = async () => {
    if (token === null || !output.active) return;
    if (!(await cancelRun(output.active.id, token))) setNotice("The run could not be stopped; it may have just ended.");
  };

  // "Runs are unavailable" is said once, above the job list, which is the part of the page that waits for the answer. The lede stays what it is
  // (it must not change length when the answer arrives: the title block would pull the page up).
  const reason = loaded?.fromCopy
    ? "Runs are unavailable: the project Mac is not reachable. These are the jobs as last saved, from the offline copy; none can run."
    : loaded && !loaded.data.runs_enabled
      ? "Runs are unavailable: this server has no run token set. The Run buttons are off."
      : loaded && token === null
        ? "The Run buttons stay off until you enter the token."
        : busy
          ? "The Run buttons stay off while a job is running."
          : null;

  const runButton = (j: JobInfo) => (
    <Button
      disabled={!unlocked || busy}
      onClick={() => {
        void start(j);
      }}
      aria-label={`Run ${j.title}`}
    >
      Run
    </Button>
  );
  const jobColumns: Column<JobInfo>[] = [
    { id: "job", header: "Job", cell: (j) => <JobCell job={j} {...(wide ? {} : { run: runButton(j) })} /> },
    ...(wide ? ([{ id: "run", header: <span className="sr-only">Run</span>, nowrap: true, cell: (j) => <span className="flex justify-end">{runButton(j)}</span> }] satisfies Column<JobInfo>[]) : []),
  ];

  const runColumns: Column<RunInfo>[] = [
    {
      id: "job",
      header: "Job",
      cell: (r) => (
        <RowHead
          main={<span className="font-medium">{r.title}</span>}
          sub={[
            parseInstant(r.started_utc) ? formatMoment(r.started_utc) : null,
            unlocked && !wide ? (
              <Button
                key="view"
                variant="quiet"
                className="-ml-4 mt-1"
                onClick={() => {
                  view(r);
                }}
              >
                View output
              </Button>
            ) : null,
          ]}
        />
      ),
    },
    { id: "status", header: "Status", nowrap: true, cell: (r) => <span className={statusClass(r.status)}>{STATUS_WORD[r.status]}</span> },
    { id: "exit", header: "Exit", kind: "num", cell: (r) => exitText(r) },
    ...(unlocked && wide
      ? ([
          {
            id: "view",
            header: <span className="sr-only">Output</span>,
            nowrap: true,
            cell: (r) => (
              <Button
                variant="quiet"
                onClick={() => {
                  view(r);
                }}
                aria-label={`View output of ${r.title}`}
              >
                View output
              </Button>
            ),
          },
        ] satisfies Column<RunInfo>[])
      : []),
  ];

  const text = output.lines.length > 0 ? (output.dropped > 0 ? `[the first ${output.dropped} lines were dropped]\n` : "") + output.lines.join("\n") : null;
  const active = output.active;

  return (
    <Page title="Runs" lead="Jobs run on the project Mac. None spends an API quota, commits or locks a prediction.">
      <div className={jobs.isPending ? "min-h-dvh" : undefined}>
        <Section title="Unlock runs" className="mt-8">
          <RunToken token={token} available={available} pending={jobs.isPending} />
        </Section>

        {/* A new section once the answer is in (not one that grew): its lead arrives with the answer, and a box that was already on screen would count as moved. The key does not change after that, so a button pressed in it keeps its focus. */}
        <Section key={jobs.isPending ? "pending" : "loaded"} title="Jobs" lead={reason}>
          {jobs.isPending ? (
            <TableSkeleton rows={7} label="Loading the jobs" />
          ) : jobs.isError ? (
            <ErrorState title="Could not list the jobs." onRetry={() => void jobs.refetch()} className="max-w-chart">
              The project Mac did not answer and the offline copy has no job list.
            </ErrorState>
          ) : (
            <PageTable caption="Jobs the page can run" columns={jobColumns} rows={loaded?.data.jobs ?? []} rowKey={(j) => j.id} empty={<Empty title="This server lists no jobs." />} />
          )}
          {notice ? (
            <p ref={noticeRef} role="status" tabIndex={-1} className="mt-4 max-w-measure-15 text-15 text-pretty text-alert">
              {notice}
            </p>
          ) : null}
        </Section>

        {jobs.isPending ? null : (
          <>
            <Section
              title="Output"
              lead={
                active ? (
                  <>
                    {active.title}: <span className={statusClass(active.status)}>{STATUS_WORD[active.status].toLowerCase()}</span>
                    {clock ? `, ${clock}` : ""}
                    {active.status === "ok" || active.status === "failed" ? `, exit ${exitText(active)}` : ""}
                  </>
                ) : undefined
              }
            >
              <div className="max-w-chart">
                {active?.status === "running" ? (
                  <div className="mb-4">
                    <Button
                      onClick={() => {
                        void cancel();
                      }}
                    >
                      Stop
                    </Button>
                  </div>
                ) : null}
                {output.notice ? (
                  <p role="status" className="mb-4 max-w-measure-15 text-15 text-pretty text-alert">
                    {output.notice}
                  </p>
                ) : null}
                {/* The end of a run is announced politely, once: a polite status that changes only when the state does (the clock beside it ticks silently). */}
                <p role="status" className="sr-only">
                  {active ? (active.status === "running" ? `${active.title} is running.` : `${active.title}: ${STATUS_WORD[active.status].toLowerCase()}.`) : ""}
                </p>
                {active ? (
                  <pre
                    ref={pane}
                    tabIndex={0}
                    role="log"
                    aria-live="off"
                    aria-label="Job output"
                    onScroll={(event) => {
                      const el = event.currentTarget;
                      following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                    }}
                    className="output-pane min-h-12 overflow-auto border border-hair bg-surface p-4 font-mono text-13 break-words whitespace-pre-wrap"
                  >
                    {text ?? (active.status === "running" ? "Waiting for output." : "This run printed nothing.")}
                  </pre>
                ) : (
                  <p className="min-h-12 border border-hair bg-surface p-4 text-15 text-ink-2">Start a job to read its output here.</p>
                )}
              </div>
            </Section>

            <Section title="Recent runs">
              <PageTable
                caption="Recent runs, newest first"
                columns={runColumns}
                rows={recent}
                rowKey={(r) => r.id}
                empty={<Empty title={loaded?.fromCopy || jobs.isError ? "Recent runs are not available now." : "No job has run since the server started."} />}
              />
              {recent.length > 0 ? <TableNote>The server keeps the last ten runs and their output in memory; a restart clears them.</TableNote> : null}
            </Section>
          </>
        )}
      </div>
      <p className="mt-18 max-w-measure-15 text-15 text-pretty text-ink-2">
        The <Link to="/health">data page</Link> shows what these jobs have collected and how fresh it is.
      </p>
    </Page>
  );
}
