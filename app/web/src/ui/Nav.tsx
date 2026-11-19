import { useEffect, useState } from "react";
import { Link, NavLink } from "react-router";
import { useApiResource } from "../api";
import { useMinuteClock } from "../lib/clock";
import type { jobsAlert as JobsAlert } from "../lib/pipeline";
import { BreakMark } from "./BreakMark";
import { ThemeToggle } from "./ThemeToggle";

const LINKS = [
  { to: "/", label: "Story", end: true },
  { to: "/live", label: "Live", end: false },
  { to: "/health", label: "Data", end: false },
] as const;

/**
 * True once the page has loaded and the browser is idle: the nav's own question waits until then, so it never competes with what the
 * page itself asks for first. (A page that asks the same question, the data page, answers it for the nav straight away: they share it.)
 */
function useAfterLoad(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let idle: number | undefined;
    let timer: number | undefined;
    const go = () => {
      const done = () => {
        setReady(true);
      };
      // Safari has no requestIdleCallback.
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(done, { timeout: 2000 });
      else timer = window.setTimeout(done, 200);
    };
    if (document.readyState === "complete") go();
    else window.addEventListener("load", go, { once: true });
    return () => {
      window.removeEventListener("load", go);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);
  return ready;
}

/**
 * The words the Data link's name gains when a scheduled job is late ("option snapshots late"), judged as the data page judges them; null
 * when there is nothing to say, the payload has not arrived or it failed. The judgement (the data page's own `jobStatuses`, in its own
 * chunk) is loaded after the page has loaded, and the payload is asked for only once it is in, so the mark costs no page anything on its
 * first load. If that chunk cannot be loaded the nav says nothing and never asks for the payload: no question it cannot judge, every minute.
 */
function useJobsAlert(): string | null {
  const ready = useAfterLoad();
  const [judge, setJudge] = useState<typeof JobsAlert | null>(null);
  const health = useApiResource("health", judge !== null);
  const clock = useMinuteClock();
  useEffect(() => {
    if (!ready) return;
    let live = true;
    import("../lib/pipeline")
      .then((m) => {
        if (live) setJudge(() => m.jobsAlert);
      })
      .catch(() => {
        // A chunk that cannot be fetched (offline, a deploy that replaced it) leaves the nav as it is: no mark, no polling.
      });
    return () => {
      live = false;
    };
  }, [ready]);
  return judge ? judge(health.data, health.isError, clock) : null;
}

/**
 * A small filled triangle (8 by 7 px) in `--alert` over the end of "Data" when a job is late: a shape, so it does not rest on colour
 * alone, and the link's name says the words. It sits in the last letter's headroom, its base above the cap line and clear of the "a",
 * ending 8 px inside the link's right edge, so it stays inside the 44 px target and clear of this link's focus ring and the toggle's.
 * Absolutely placed, so the link, the nav and its targets keep their size and nothing moves when it appears; it does not fade in.
 */
function LateMark() {
  return (
    <svg viewBox="0 0 8 8" width="8" height="8" aria-hidden data-late-mark className="pointer-events-none absolute -top-1 right-0 size-2 text-alert">
      <path d="M4 1 8 8H0Z" fill="currentColor" />
    </svg>
  );
}

/** The slim top bar on every width: wordmark, Story, Live, Data, theme toggle; every target at least 44 by 44 px. It fits at 360 px with no menu. */
export function Nav() {
  const alert = useJobsAlert();
  return (
    <header className="border-b border-hair">
      <nav aria-label="Main" className="gutters">
        <div className="mx-auto flex max-w-plate items-center justify-between">
          {/* At 360px and below the mark stands alone (the word stays, hidden, as the link's name) so nothing touches "Story". */}
          <Link to="/" className="inline-flex min-h-touch min-w-touch items-center gap-2 font-serif text-20 font-semibold no-underline">
            <BreakMark />
            <span className="max-[360px]:sr-only">Earnings</span>
          </Link>
          {/* The toggle's padding is pulled back so its icon (at 360 px) or word ends flush with the plate's right edge. */}
          <div className="-mr-3 flex items-center md:-mr-2">
            <ul className="flex items-center">
              {LINKS.map((l) => (
                <li key={l.to}>
                  <NavLink
                    to={l.to}
                    end={l.end}
                    className="inline-flex min-h-touch min-w-touch items-center justify-center px-2 text-15 font-medium text-ink-2 no-underline transition-colors hover:text-ink aria-[current=page]:text-ink aria-[current=page]:underline aria-[current=page]:decoration-ink aria-[current=page]:decoration-2 aria-[current=page]:underline-offset-8"
                  >
                    {l.to === "/health" ? (
                      <span className="relative">
                        {l.label}
                        {alert ? (
                          <>
                            <span className="sr-only">, {alert}</span>
                            <LateMark />
                          </>
                        ) : null}
                      </span>
                    ) : (
                      l.label
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
            <ThemeToggle />
          </div>
        </div>
      </nav>
    </header>
  );
}
