// Runs view: unlock with the run token, start one of the allowlisted jobs on the project Mac, and follow its output.
import { Play, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { cancelRun, checkToken, getStoredToken, loadJobs, startRun, storeToken, streamRun } from "../api";
import { DASH, dateTimeUtc, elapsed, relative } from "../format";
import { useNow } from "../hooks";
import type { JobsResponse, RunInfo, RunStatus } from "../types";

// ANSI CSI escape sequences (colours, cursor moves). The output pane is plain text, where they would show as
// stray "[0m" fragments, so they are stripped from every line. Other control characters pass through.
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * The output pane keeps the newest lines only; a long run would otherwise make every flush slower. (The server
 * keeps up to 20,000 lines per run, MAX_LINES in app/api/jobs.py.)
 */
const MAX_LINES = 5000;

interface Props {
  /** The snapshot came from the live API, not the offline copy. */
  online: boolean;
  /** The server has a usable run token configured (always false on the offline copy). */
  runsEnabled: boolean;
  /** Changes whenever a fresh snapshot arrives; refreshes the recent-runs list with it. */
  version: number;
}

function statusClass(s: RunStatus): string {
  return s === "ok" ? "st-scored" : s === "running" ? "st-running" : "st-warn";
}

/**
 * Token unlock, job list, live output and recent runs.
 *
 * Output path: streamRun delivers lines into `pending` (a ref), which is flushed into the `lines` state in
 * batches, and `lines` keeps only the newest MAX_LINES. `received` counts the lines taken from the stream and is
 * where a restarted stream resumes. The token lives in sessionStorage (api.ts) and in `token`; runs are
 * `unlocked` only when the server allows them as well. Every view stays mounted (see App), so a followed run
 * keeps streaming while another tab is showing.
 */
export function Runs({ online, runsEnabled, version }: Props) {
  const [jobs, setJobs] = useState<JobsResponse | null>(null);
  const [jobsFromCopy, setJobsFromCopy] = useState(false);
  const [dropped, setDropped] = useState(0);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(getStoredToken);
  const [input, setInput] = useState("");
  const [authMsg, setAuthMsg] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [active, setActive] = useState<RunInfo | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);

  // Refs hold what the stream callbacks and effects read without causing a render: the stream's AbortController,
  // the lines waiting to be flushed (`pending`) and the timer that flushes them, the output pane element,
  // whether the pane follows the end (`stick`; the `follow` state mirrors it for the "Jump to the end" button),
  // how many lines of the active run have arrived (`received`, where a restarted stream resumes) and how many
  // were trimmed off the front (`droppedRef`; the `dropped` state mirrors it for display).
  const abort = useRef<AbortController | null>(null);
  const pending = useRef<string[]>([]);
  const flushTimer = useRef<number | null>(null);
  const pane = useRef<HTMLPreElement | null>(null);
  const stick = useRef(true);
  const received = useRef(0);
  const droppedRef = useRef(0);

  const running = active?.status === "running";
  // Ticks every second only while a run is going (its elapsed clock); the slow clock is enough for "x min ago".
  const now = useNow(running ? 1000 : 30_000);
  // Runs need the live API with a token configured; the offline copy and its job list can only be read.
  // `unlocked` also needs the token the user entered.
  const enabled = online && runsEnabled && !jobsFromCopy;
  const unlocked = enabled && token !== null;

  // With `online` false the static copy's job list is the only one that can answer, so the API is not tried.
  const refreshJobs = useCallback(() => {
    loadJobs(online)
      .then((j) => {
        setJobs(j.data);
        setJobsFromCopy(j.fromCopy);
        setJobsError(null);
      })
      .catch(() => {
        setJobs(null);
        setJobsFromCopy(false);
        setJobsError(
          online
            ? "The project Mac is not reachable and the offline copy carries no job list, so the jobs cannot be listed."
            : "Offline copy: the project Mac is not reachable and this copy carries no job list (/data/jobs.json is not published yet).",
        );
      });
  }, [online]);

  // Re-read the job list whenever a fresh snapshot arrives (about once a minute); that also refreshes "Recent runs".
  useEffect(() => {
    refreshJobs();
  }, [version, refreshJobs]);

  const lock = useCallback(() => {
    storeToken(null);
    setToken(null);
  }, []);

  // Moves the lines collected in `pending` into state in one update. They are batched (see onLine) because a
  // state update per line of a verbose job would re-render the pane for every line.
  const flush = useCallback(() => {
    flushTimer.current = null;
    const batch = pending.current;
    if (batch.length === 0) return;
    pending.current = [];
    setLines((prev) => {
      const all = prev.concat(batch);
      // Keep the newest MAX_LINES and count what fell off, so the pane can say so.
      if (all.length <= MAX_LINES) return all;
      droppedRef.current += all.length - MAX_LINES;
      setDropped(droppedRef.current);
      return all.slice(-MAX_LINES);
    });
  }, []);

  // Follows `run`'s output from the number of lines already received. `retried` limits the automatic restart
  // after a stream error to one.
  const streamFrom = useCallback(
    (run: RunInfo, tok: string, ctl: AbortController, retried: boolean) => {
      void streamRun(
        run.id,
        tok,
        received.current,
        {
          onLine: (l) => {
            received.current += 1;
            pending.current.push(l.replace(ANSI, ""));
            // The first line arms an 80 ms timer; the flush then takes everything that arrived by then.
            if (flushTimer.current === null) flushTimer.current = window.setTimeout(flush, 80);
          },
          onEnd: (final) => {
            // Show the last lines before the status flips. An end event from a stream that is no longer the
            // active run (a newer one was attached meanwhile) must not overwrite it.
            flush();
            setActive((cur) => (cur && cur.id === final.id ? final : cur));
            refreshJobs();
          },
          onError: (m) => {
            flush();
            // "wrong token" is the message streamRun gives for HTTP 401.
            if (m === "wrong token") {
              setNotice("The token was refused; locked.");
              lock();
            } else if (!retried && !ctl.signal.aborted) {
              streamFrom(run, tok, ctl, true); // one more attempt, resuming after the last line received
            } else {
              setNotice(`Output stream lost: ${m}. Use "View output" to reattach.`);
            }
          },
        },
        ctl.signal,
      );
    },
    [flush, lock, refreshJobs],
  );

  // Follow `run` from its first line: stop the previous stream, clear the pane and the counters, follow the end again.
  const attach = useCallback(
    (run: RunInfo, tok: string) => {
      abort.current?.abort();
      const ctl = new AbortController();
      abort.current = ctl;
      pending.current = [];
      received.current = 0;
      droppedRef.current = 0;
      setDropped(0);
      setLines([]);
      setActive(run);
      setNotice(null);
      stick.current = true;
      setFollow(true);
      streamFrom(run, tok, ctl, false);
    },
    [streamFrom],
  );

  // Pick up a run that is already going (page reload, another tab) once unlocked. Only once, so a later job-list
  // refresh does not pull the pane away from a run the user chose to view; unlock() re-arms it.
  const attachedOnce = useRef(false);
  useEffect(() => {
    if (!unlocked || !jobs || attachedOnce.current || token === null) return;
    attachedOnce.current = true;
    const live = jobs.runs.find((r) => r.status === "running");
    if (live) attach(live, token);
  }, [unlocked, jobs, token, attach]);

  useEffect(() => () => abort.current?.abort(), []);

  // Auto-scroll to the end unless the reader scrolled up.
  useEffect(() => {
    const el = pane.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const onScroll = () => {
    const el = pane.current;
    if (!el) return;
    // Within 24 px of the bottom counts as the end: scroll positions can be fractional and never land exactly on it.
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    stick.current = atEnd;
    setFollow(atEnd);
  };

  const jumpToEnd = () => {
    const el = pane.current;
    if (el) el.scrollTop = el.scrollHeight;
    stick.current = true;
    setFollow(true);
  };

  // Checks the token with the server before keeping it, so a typo is refused here (and counted once by the
  // server's throttle).
  const unlock = async (e: FormEvent) => {
    e.preventDefault();
    const t = input.trim();
    if (!t) return;
    setChecking(true);
    setAuthMsg(null);
    const r = await checkToken(t);
    setChecking(false);
    if (r === "ok") {
      storeToken(t);
      setToken(t);
      setInput("");
      // Let the effect above adopt a run that is already going.
      attachedOnce.current = false;
    } else {
      setAuthMsg(
        r === "wrong" ? "Wrong token."
        : r === "limited" ? "Too many wrong tokens; try again later."
        : r === "disabled" ? "Runs are disabled on this server."
        : "The server is not reachable.",
      );
    }
  };

  const run = async (jobId: string) => {
    if (token === null) return;
    setNotice(null);
    const r = await startRun(jobId, token);
    if (r.kind === "started") {
      attach(r.run, token);
      refreshJobs();
    } else if (r.kind === "busy") {
      setNotice(`busy: ${r.message}`);
      refreshJobs();
    } else if (r.kind === "unauthorized") {
      // Refused, throttled or runs disabled: forget the token.
      lock();
      setAuthMsg("The token was refused. Enter it again.");
    } else {
      setNotice(r.message);
    }
  };

  const stop = async () => {
    if (token === null || !active) return;
    const ok = await cancelRun(active.id, token);
    if (!ok) setNotice("Could not stop the run (it may have just ended).");
  };

  // Why the Run buttons are disabled, the most basic cause first; null when they can be used. Shown as text and
  // as the buttons' tooltip.
  const reason: string | null = !online || jobsFromCopy
    ? "Run buttons are disabled: this is the offline copy and the project Mac is not reachable."
    : !runsEnabled
      ? "Run buttons are disabled: runs are disabled on this server (no run token is set)."
      : token === null
        ? "Run buttons are disabled: enter the run token to unlock."
        : running
          ? "Run buttons are disabled while a run is in progress."
          : null;

  // Frozen at the end time once the run has ended, otherwise ticking against `now`. `now` is the browser's clock
  // and the start time the server's, so skew can put it a few seconds off; elapsed() clamps a negative value to 0.
  const clock = active
    ? elapsed(((active.ended_utc ? Date.parse(active.ended_utc) : now) - Date.parse(active.started_utc)) / 1000)
    : null;
  const recent = jobs?.runs ?? [];

  // The output pane shows a hint before any run is attached; once attached, the kept lines (preceded by a notice
  // when the oldest were trimmed), or "Waiting for output" / "No output." while there are none.
  return (
    <>
      <p className="view-lede panel-lede">
        Runs execute on the project Mac. None spends an API quota, commits, or pre-registers a prediction.
      </p>

      <section className="panel panel-token tv-hide" aria-labelledby="h-token">
        <h2 id="h-token">Run token</h2>
        {unlocked ? (
          <p>
            Unlocked for this tab. <button type="button" className="link" onClick={lock}>Lock</button>
          </p>
        ) : (
          <form onSubmit={unlock} className="token-form">
            <label htmlFor="token">Token</label>
            <input
              id="token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={!enabled}
              aria-describedby="token-msg"
            />
            <button type="submit" disabled={!enabled || checking || input.trim() === ""}>
              {checking ? "Checking" : "Unlock"}
            </button>
          </form>
        )}
        <p id="token-msg" className={authMsg ? "warn" : "muted"} role="status">
          {authMsg ?? (token !== null && !enabled ? "A token is kept in this tab, but runs are unavailable right now." : "Kept in this tab only; closing it clears it.")}
        </p>
      </section>

      <section className="panel panel-jobs-list tv-hide" aria-labelledby="h-joblist">
        <h2 id="h-joblist">Jobs</h2>
        {jobsError && <p className="warn">{jobsError}</p>}
        {reason && !jobsError && <p className="muted">{reason}</p>}
        {jobs && (
          <div className="scroll">
            <ol className="joblist">
              {jobs.jobs.map((j) => (
                <li key={j.id}>
                  <div className="job-text">
                    <h3>{j.title}</h3>
                    <p>{j.about}</p>
                    <code className="cmd-inline">{j.command}</code>
                  </div>
                  <button
                    type="button"
                    className="run"
                    disabled={!unlocked || running}
                    onClick={() => void run(j.id)}
                    title={reason ?? `Run ${j.title}`}
                    aria-label={`Run ${j.title}`}
                  >
                    <Play size={14} strokeWidth={1.75} aria-hidden="true" /> Run
                  </button>
                </li>
              ))}
            </ol>
          </div>
        )}
      </section>

      <section className="panel panel-output tv-hide" aria-labelledby="h-out">
        <div className="panel-head">
          <h2 id="h-out">Output</h2>
          {active && (
            <p className="runline">
              <span>{active.title}</span>
              <span className={statusClass(active.status)}>{active.status}</span>
              <span className="mono">{clock}</span>
              {active.exit_code !== null && <span className="mono">exit {active.exit_code}</span>}
            </p>
          )}
          {running && (
            <button type="button" className="run stop" onClick={() => void stop()}>
              <Square size={13} strokeWidth={1.75} aria-hidden="true" /> Stop
            </button>
          )}
        </div>
        {notice && <p className="warn" role="status">{notice}</p>}
        <pre
          ref={pane}
          className="output"
          tabIndex={0}
          role="log"
          aria-label="Job output"
          onScroll={onScroll}
        >
          {active ? (lines.length > 0 ? (dropped > 0 ? `[first ${dropped} lines dropped]\n` : "") + lines.join("\n") : running ? "Waiting for output" : "No output.") : "Start a job to see its output here."}
        </pre>
        {!follow && (
          <button type="button" className="link jump" onClick={jumpToEnd}>Jump to the end</button>
        )}
      </section>

      <section className="panel panel-recent" aria-labelledby="h-recent">
        <h2 id="h-recent">Recent runs</h2>
        {recent.length === 0 ? (
          <p className="empty">{jobsError ? DASH : jobsFromCopy ? "Recent runs are not available in the offline copy." : "No runs since the server started."}</p>
        ) : (
          <div className="scroll">
            <table className="stack cols-4">
              <caption className="sr-only">Recent runs, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Job</th>
                  <th scope="col">Started</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="num">Exit</th>
                  <th scope="col" className="c-view tv-hide"><span className="sr-only">Output</span></th>
                </tr>
              </thead>
              <tbody>
                {recent.map((r) => (
                  <tr key={r.id}>
                    <th scope="row" className="lead">{r.title}</th>
                    <td data-label="Started" title={dateTimeUtc(r.started_utc)}>{relative(r.started_utc, now)}</td>
                    <td className={statusClass(r.status)} data-label="Status">{r.status}</td>
                    <td className="num" data-label="Exit">{r.exit_code ?? DASH}</td>
                    <td className="c-view tv-hide">
                      {unlocked && token !== null && (
                        <button type="button" className="link" onClick={() => attach(r, token)}>
                          View output
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
