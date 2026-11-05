import { Play, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { cancelRun, checkToken, getStoredToken, loadJobs, startRun, storeToken, streamRun } from "../api";
import { DASH, dateTimeUtc, elapsed, relative } from "../format";
import { useNow } from "../hooks";
import type { JobsResponse, RunInfo, RunStatus } from "../types";

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** The output pane keeps the newest lines only; a long run would otherwise make every flush slower. */
const MAX_LINES = 5000;

interface Props {
  online: boolean;
  runsEnabled: boolean;
  /** Changes whenever a fresh snapshot arrives; refreshes the recent-runs list with it. */
  version: number;
}

function statusClass(s: RunStatus): string {
  return s === "ok" ? "st-scored" : s === "running" ? "st-running" : "st-warn";
}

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

  const abort = useRef<AbortController | null>(null);
  const pending = useRef<string[]>([]);
  const flushTimer = useRef<number | null>(null);
  const pane = useRef<HTMLPreElement | null>(null);
  const stick = useRef(true);
  const received = useRef(0);
  const droppedRef = useRef(0);

  const running = active?.status === "running";
  const now = useNow(running ? 1000 : 30_000);
  const enabled = online && runsEnabled && !jobsFromCopy;
  const unlocked = enabled && token !== null;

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

  useEffect(() => {
    refreshJobs();
  }, [version, refreshJobs]);

  const lock = useCallback(() => {
    storeToken(null);
    setToken(null);
  }, []);

  const flush = useCallback(() => {
    flushTimer.current = null;
    const batch = pending.current;
    if (batch.length === 0) return;
    pending.current = [];
    setLines((prev) => {
      const all = prev.concat(batch);
      if (all.length <= MAX_LINES) return all;
      droppedRef.current += all.length - MAX_LINES;
      setDropped(droppedRef.current);
      return all.slice(-MAX_LINES);
    });
  }, []);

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
            if (flushTimer.current === null) flushTimer.current = window.setTimeout(flush, 80);
          },
          onEnd: (final) => {
            flush();
            setActive((cur) => (cur && cur.id === final.id ? final : cur));
            refreshJobs();
          },
          onError: (m) => {
            flush();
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

  // Pick up a run that is already going (page reload, another tab) once unlocked.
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

  const reason: string | null = !online || jobsFromCopy
    ? "Run buttons are disabled: this is the offline copy and the project Mac is not reachable."
    : !runsEnabled
      ? "Run buttons are disabled: runs are disabled on this server (no run token is set)."
      : token === null
        ? "Run buttons are disabled: enter the run token to unlock."
        : running
          ? "Run buttons are disabled while a run is in progress."
          : null;

  const clock = active
    ? elapsed(((active.ended_utc ? Date.parse(active.ended_utc) : now) - Date.parse(active.started_utc)) / 1000)
    : null;
  const recent = jobs?.runs ?? [];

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
