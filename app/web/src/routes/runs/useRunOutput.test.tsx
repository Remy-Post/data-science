import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunInfo } from "../../api/runs";
import { MAX_LINES, stripAnsi, useRunOutput } from "./useRunOutput";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const RUN: RunInfo = { id: "r1", job: "tests", title: "Test suite", started_utc: "2026-11-17T17:00:00Z", ended_utc: null, status: "running", exit_code: null, lines: 0 };
const enc = new TextEncoder();
const body = (...frames: string[]) =>
  new Response(
    new ReadableStream({
      start(c) {
        for (const f of frames) c.enqueue(enc.encode(f));
        c.close();
      },
    }),
  );

describe("stripAnsi", () => {
  it("removes terminal colour and cursor codes and nothing else", () => {
    expect(stripAnsi(`${String.fromCharCode(27)}[32m...${String.fromCharCode(27)}[0m passed [100%]`)).toBe("... passed [100%]");
  });
});

describe("useRunOutput", () => {
  const callbacks = () => ({ onEnded: vi.fn(), onRefused: vi.fn(), onLost: vi.fn() });

  it("resumes a retry from the server's absolute line number, not from the count of lines it has shown", async () => {
    vi.useFakeTimers();
    // The server had dropped 20,000 lines: the first line it sends is number 20,001.
    const urls: string[] = [];
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        urls.push(url);
        call += 1;
        return call === 1 ? Promise.resolve(body(`event: gap\ndata: {"lost": 20000}\n\n`, `id: 20001\nevent: line\ndata: "a"\n\n`, `id: 20002\nevent: line\ndata: "b"\n\n`)) : Promise.reject(new TypeError("down"));
      }),
    );
    const cb = callbacks();
    const { result } = renderHook(() => useRunOutput(cb));
    act(() => {
      result.current.attach(RUN, "t");
    });
    // The first attempt reads two lines, the connection closes without an end, and every resume fails: after the retries the hook tries once more.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40_000);
    });
    const starts = urls.map((u) => Number(/start=(\d+)/.exec(u)?.[1]));
    expect(starts[0]).toBe(0);
    // Every later request, in both attempts, asks from line 20,002 on: never from 2 (the two lines shown).
    expect(starts.slice(1).every((n) => n === 20002)).toBe(true);
    expect(starts.length).toBeGreaterThan(4);
    expect(cb.onLost).toHaveBeenCalledTimes(1);
    expect(result.current.notice).toMatch(/stream was lost/);
  });

  it("keeps the newest lines when more than the cap arrive, and says how many it dropped", async () => {
    const frames = Array.from({ length: MAX_LINES + 25 }, (_, i) => `id: ${i + 1}\nevent: line\ndata: "l${i + 1}"\n\n`);
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(body(...frames, `event: end\ndata: ${JSON.stringify({ ...RUN, status: "ok", exit_code: 0 })}\n\n`))));
    const cb = callbacks();
    const { result } = renderHook(() => useRunOutput(cb));
    act(() => {
      result.current.attach(RUN, "t");
    });
    await vi.waitFor(() => {
      expect(cb.onEnded).toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect(result.current.lines.at(-1)).toBe(`l${MAX_LINES + 25}`);
    });
    expect(result.current.lines).toHaveLength(MAX_LINES);
    expect(result.current.dropped).toBe(25);
    expect(result.current.active?.status).toBe("ok");
  });

  it("stops following when told to: the stream is aborted, and a notice says why unless one is already there", async () => {
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        signal = init?.signal;
        return Promise.resolve(new Response(new ReadableStream({ start: () => undefined })));
      }),
    );
    const { result } = renderHook(() => useRunOutput(callbacks()));
    act(() => {
      result.current.attach(RUN, "t");
    });
    await vi.waitFor(() => {
      expect(signal).toBeDefined();
    });
    act(() => {
      result.current.stop("Locked: the output stopped.");
    });
    expect(signal?.aborted).toBe(true);
    expect(result.current.notice).toBe("Locked: the output stopped.");
    act(() => {
      result.current.stop("something else");
    });
    expect(result.current.notice).toBe("Locked: the output stopped.");
  });

  it("settles the followed run from a newer record, and only that run", () => {
    const { result } = renderHook(() => useRunOutput(callbacks()));
    act(() => {
      result.current.attach(RUN, "t");
    });
    act(() => {
      result.current.settle({ ...RUN, id: "other", status: "ok" });
    });
    expect(result.current.active?.status).toBe("running");
    act(() => {
      result.current.settle({ ...RUN, status: "ok", exit_code: 0 });
    });
    expect(result.current.active?.status).toBe("ok");
  });
});
