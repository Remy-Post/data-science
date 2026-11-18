import { useCallback, useEffect, useRef, useState } from "react";
import { streamRun, type RunInfo } from "../../api/runs";

/** The output pane keeps the newest lines only; a long run would otherwise make every flush slower. */
export const MAX_LINES = 5000;

/** Terminal colour and cursor codes, removed from the output (ESC [ ... final byte). Built from the character code to keep the pattern readable. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");
export const stripAnsi = (line: string): string => line.replace(ANSI, "");

export type RunOutput = {
  /** The run being followed, or null. Its status is updated when the stream ends. */
  active: RunInfo | null;
  lines: string[];
  /** Lines dropped from the front of the pane (more than MAX_LINES arrived). */
  dropped: number;
  /** A sentence about the stream (it was lost, the token was refused), or null. */
  notice: string | null;
  /** Follow a run from its first line. */
  attach: (run: RunInfo, token: string) => void;
  /** Stop following (the page was locked, or left): the stream is aborted and the token it was given is no longer held. The text on screen stays; `message` says why. */
  stop: (message?: string) => void;
  /** Replace the followed run's record with a newer one from the jobs list (a stream that dropped never learned the run had ended). */
  settle: (run: RunInfo) => void;
  clearNotice: () => void;
};

/**
 * Follows one run's output: lines arrive in batches (one render per 80 ms, not one per line), the pane keeps the newest
 * MAX_LINES, a lost connection is retried once from the last line and then reported. Following stops when the page does.
 */
export function useRunOutput(callbacks: { onEnded: (run: RunInfo) => void; onRefused: () => void; onLost: () => void }): RunOutput {
  const [active, setActive] = useState<RunInfo | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [dropped, setDropped] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const pending = useRef<string[]>([]);
  const timer = useRef<number | null>(null);
  const shown = useRef<string[]>([]);
  const received = useRef(0);
  const droppedRef = useRef(0);
  // The latest callbacks, read when the stream calls back (so following need not restart when the page re-renders).
  const latest = useRef(callbacks);
  useEffect(() => {
    latest.current = callbacks;
  });

  const flush = useCallback(() => {
    timer.current = null;
    const batch = pending.current;
    if (batch.length === 0) return;
    pending.current = [];
    let all = shown.current.concat(batch);
    if (all.length > MAX_LINES) {
      droppedRef.current += all.length - MAX_LINES;
      all = all.slice(-MAX_LINES);
      setDropped(droppedRef.current);
    }
    shown.current = all;
    setLines(all);
  }, []);

  const follow = useCallback(
    async (run: RunInfo, token: string, controller: AbortController) => {
      // A lost connection is retried once, from the last line received; after that it is reported.
      for (let attempt = 0; attempt < 2 && !controller.signal.aborted; attempt += 1) {
        const outcome: { failure: string | null } = { failure: null };
        await streamRun(
          run.id,
          token,
          received.current,
          {
            onLine: (line, id) => {
              // The server's own line number, so a retry resumes from the right place even after it dropped lines beyond its cap.
              received.current = id ?? received.current + 1;
              pending.current.push(stripAnsi(line));
              timer.current ??= window.setTimeout(flush, 80);
            },
            onGap: (lost) => {
              pending.current.push(`[${lost} earlier lines are no longer kept by the server]`);
              timer.current ??= window.setTimeout(flush, 80);
            },
            onEnd: (final) => {
              flush();
              setActive((current) => (current?.id === final.id ? final : current));
              latest.current.onEnded(final);
            },
            onError: (message) => {
              outcome.failure = message;
            },
          },
          controller.signal,
        );
        flush();
        if (outcome.failure === null) return;
        if (outcome.failure === "wrong token") {
          setNotice("The server refused the token, so it is locked again.");
          latest.current.onRefused();
          return;
        }
      }
      if (!controller.signal.aborted) {
        setNotice("The output stream was lost. Use “View output” on the run to follow it again.");
        latest.current.onLost();
      }
    },
    [flush],
  );

  const attach = useCallback(
    (run: RunInfo, token: string) => {
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      pending.current = [];
      shown.current = [];
      received.current = 0;
      droppedRef.current = 0;
      setDropped(0);
      setLines([]);
      setActive(run);
      setNotice(null);
      void follow(run, token, controller);
    },
    [follow],
  );

  const stop = useCallback((message?: string) => {
    // A notice already on screen (the server refused the token) says more than "locked", so it stays.
    if (message) setNotice((current) => current ?? message);
    abort.current?.abort();
    abort.current = null;
    pending.current = [];
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const settle = useCallback((run: RunInfo) => {
    setActive((current) => (current?.id === run.id ? run : current));
  }, []);

  useEffect(
    () => () => {
      abort.current?.abort();
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return {
    active,
    lines,
    dropped,
    notice,
    attach,
    stop,
    settle,
    clearNotice: () => {
      setNotice(null);
    },
  };
}
