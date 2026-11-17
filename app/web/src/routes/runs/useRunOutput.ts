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
  clearNotice: () => void;
};

/**
 * Follows one run's output: lines arrive in batches (one render per 80 ms, not one per line), the pane keeps the newest
 * MAX_LINES, a lost connection is retried once from the last line and then reported. Following stops when the page does.
 */
export function useRunOutput(callbacks: { onEnded: (run: RunInfo) => void; onRefused: () => void }): RunOutput {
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
            onLine: (line) => {
              received.current += 1;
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
      if (!controller.signal.aborted) setNotice("The output stream was lost. Use “View output” on the run to follow it again.");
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
    clearNotice: () => {
      setNotice(null);
    },
  };
}
