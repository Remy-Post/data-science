// Data view: how healthy every input to the live test is (scheduled jobs, option snapshots, price files,
// Alpha Vantage histories, processed data, provenance).
import { DASH, dateTimeUtc, int, pct, relative, timeUtc, truncate } from "../format";
import type { HealthSection } from "../types";

// The scheduled jobs shown, in display order. These are the keys of BOT_SUBJECTS in app/api/data.py: a job missing
// there is never in `health.jobs`.
const JOB_NAMES = ["options-snapshot", "daily-data", "sec-collect"] as const;

// Rebuild order for data/processed (README, "Rebuilding the processed data"). Shown to be run in a terminal: the
// Runs page cannot start these, they are not in app/api/jobs.py.
const REBUILD = [
  ".venv/bin/python -m src.events",
  ".venv/bin/python -m src.labels",
  ".venv/bin/python -m src.fundamentals",
  ".venv/bin/python -m src.features",
];
// The Results tables stay stale after a rebuild until this rewrites them; it is also the "Validation tables" job
// on the Runs page.
const REFRESH_TABLES = ".venv/bin/python -m src.evaluate";

/** "2026-11-05T01:32:17Z" -> "2026-11-05 01:32" (the column header says UTC). */
function minutes(iso: string): string {
  return dateTimeUtc(iso).replace(" UTC", "");
}

/**
 * Newest commit of each scheduled job. The jobs commit their output, so a commit is the proof that one ran;
 * "none in 10 days" matches the server's look-back (bot_runs(days=10) in app/api/data.py).
 */
function Jobs({ health, now }: { health: HealthSection; now: number }) {
  return (
    <section className="panel panel-jobs" aria-labelledby="h-jobs">
      <h2 id="h-jobs">Scheduled jobs</h2>
      <table className="stack until-laptop">
        <caption className="sr-only">Newest commit of each scheduled job</caption>
        <thead>
          <tr>
            <th scope="col">Job</th>
            <th scope="col">Last commit</th>
            <th scope="col" className="c-subject">Subject</th>
          </tr>
        </thead>
        <tbody>
          {JOB_NAMES.map((k) => {
            const j = health.jobs[k];
            return (
              <tr key={k}>
                <th scope="row" className="lead mono nowrap">{k}</th>
                <td data-label="Last commit">{j ? relative(j.committed, now) : "none in 10 days"}</td>
                <td className="c-subject rest muted" data-label="Subject" title={j?.subject}>
                  {j ? truncate(j.subject, 64) : DASH}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/**
 * The most recent option-snapshot runs: start time, trigger and how many tickers' chains came back ok.
 * "workflow_dispatch" is GitHub's name for a manual run.
 */
function Snapshots({ health, now }: { health: HealthSection; now: number }) {
  return (
    <section className="panel panel-snapshots" aria-labelledby="h-snap">
      <h2 id="h-snap">Option snapshot runs</h2>
      {health.snapshots.length === 0 ? (
        <p className="empty">No snapshot runs recorded.</p>
      ) : (
        <div className="scroll">
          <table className="stack until-laptop">
            <caption className="sr-only">Most recent option snapshot runs</caption>
            <thead>
              <tr>
                <th scope="col">Started (UTC)</th>
                <th scope="col">Ago</th>
                <th scope="col">Trigger</th>
                <th scope="col" className="num">ok / total</th>
              </tr>
            </thead>
            <tbody>
              {health.snapshots.map((s) => (
                <tr key={s.run_id}>
                  <th scope="row" className="lead nowrap mono">{minutes(s.started_utc)}</th>
                  <td className="muted nowrap" data-label="Ago">{relative(s.started_utc, now)}</td>
                  <td className="half muted" data-label="Trigger">{s.trigger === "workflow_dispatch" ? "manual" : s.trigger}</td>
                  <td className="num nowrap" data-label="ok / total">
                    {s.ok} / {s.total}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * How many of the universe's Alpha Vantage histories are on disk, and which are missing. `share` is 0 for an
 * empty universe, not NaN. The newest calendar's file name (`calendar_2026-11-04.csv`) is shown as its date.
 */
function AlphaVantage({ health }: { health: HealthSection }) {
  const av = health.alpha_vantage;
  const share = av.universe > 0 ? av.have / av.universe : 0;
  return (
    <section className="panel panel-av" aria-labelledby="h-av">
      <h2 id="h-av">Alpha Vantage coverage</h2>
      <p>
        <span className="mono">{av.have}</span> of <span className="mono">{av.universe}</span> histories in
        <span className="muted"> ({pct(share, 0)}).</span>
        {av.newest_calendar && <span className="muted"> Newest calendar {av.newest_calendar.replace(/^calendar_|\.csv$/g, "")}.</span>}
      </p>
      <div className="meter" role="img" aria-label={`${av.have} of ${av.universe} histories`}>
        <div className="meter-fill" style={{ width: `${share * 100}%` }} />
      </div>
      {av.missing.length > 0 && (
        <>
          <h3>Missing ({av.missing.length})</h3>
          <p className="tickers mono">{av.missing.join(" ")}</p>
        </>
      )}
    </section>
  );
}

/**
 * How many price files end on each date, and which are more than 5 sessions behind the newest market bar (the
 * server counts weekdays). Only reporters are refreshed daily, so a file one day behind is normal and not flagged.
 */
function Prices({ health }: { health: HealthSection }) {
  const p = health.prices;
  const dates = Object.entries(p.by_last_date);
  return (
    <section className="panel panel-prices" aria-labelledby="h-prices">
      <h2 id="h-prices">Price files</h2>
      <p>
        <span className="mono">{p.files}</span> files, newest market bar <span className="mono">{p.market_last ?? DASH}</span>.
      </p>
      <table className="plain">
        <caption className="sr-only">Price files by last date</caption>
        <thead>
          <tr>
            <th scope="col">Last date</th>
            <th scope="col" className="num">Files</th>
          </tr>
        </thead>
        <tbody>
          {dates.map(([d, n]) => (
            <tr key={d}>
              <th scope="row" className="mono">{d}</th>
              <td className="num">{n}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {p.old.length > 0 && (
        <p className="warn-line">
          <span className="warn">More than 5 sessions behind: </span>
          <span className="mono">{p.old.map((o) => `${o.ticker} ${o.last}`).join(", ")}</span>
        </p>
      )}
    </section>
  );
}

/**
 * Whether data/processed is out of date: some tickers have an Alpha Vantage history that arrived after the files
 * were built. If so, lists the commands that rebuild it, in order (REBUILD). The events line appears only when
 * events_summary.json had data.
 */
function Processed({ health }: { health: HealthSection }) {
  const pr = health.processed;
  const ev = health.events;
  return (
    <section className="panel panel-processed" aria-labelledby="h-proc">
      <h2 id="h-proc">data/processed</h2>
      {pr.rebuild_needed ? (
        <>
          <p>
            <span className="warn">Rebuild needed:</span> {pr.stale_tickers.length} tickers have an Alpha Vantage history that
            arrived after the files were built.
          </p>
          <h3>Rebuild, in this order</h3>
          <pre className="cmd">{REBUILD.join("\n")}</pre>
          <p className="muted">Then, to refresh the Results tables:</p>
          <pre className="cmd">{REFRESH_TABLES}</pre>
          <h3 className="tv-hide">Tickers affected</h3>
          <p className="tickers mono tv-hide">{pr.stale_tickers.join(" ")}</p>
        </>
      ) : (
        <p>Up to date.</p>
      )}
      {ev.events != null && (
        <p className="muted">
          {int(ev.events)} events from {int(ev.filings)} filings, {int(ev.companies)} companies.
        </p>
      )}
    </section>
  );
}

/**
 * Latest retrieval of each dataset (data/_provenance.csv). The tooltip has the full date and time; the clock time
 * beside the age shows only on wide layouts (`when-wide`).
 */
function Provenance({ health, now }: { health: HealthSection; now: number }) {
  return (
    <section className="panel panel-provenance" aria-labelledby="h-prov">
      <h2 id="h-prov">Provenance</h2>
      <div className="scroll">
        <table className="stack until-laptop">
          <caption className="sr-only">Latest retrieval of each dataset</caption>
          <thead>
            <tr>
              <th scope="col">Dataset</th>
              <th scope="col">Retrieved</th>
              <th scope="col" className="c-source">Source</th>
              <th scope="col" className="num">Rows</th>
            </tr>
          </thead>
          <tbody>
            {health.provenance.map((r) => (
              <tr key={r.dataset}>
                <th scope="row" className="lead mono">{r.dataset}</th>
                <td data-label="Retrieved" title={dateTimeUtc(r.retrieved_at_utc)}>
                  {relative(r.retrieved_at_utc, now)} <span className="muted when-wide">{timeUtc(r.retrieved_at_utc)}</span>
                </td>
                <td className="half muted c-source" data-label="Source">{r.source ?? DASH}</td>
                <td className="num" data-label="Rows">{int(r.rows)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * The Data view in three columns (`col-a`, `col-b`, `col-c`). On a phone the columns dissolve (`display:
 * contents`) and the panels flow as one list; wider layouts place them as columns.
 */
export function Data({ health, now }: { health: HealthSection; now: number }) {
  return (
    <>
      <div className="col col-a">
        <Jobs health={health} now={now} />
        <Processed health={health} />
      </div>
      <div className="col col-b">
        <Snapshots health={health} now={now} />
        <Prices health={health} />
      </div>
      <div className="col col-c">
        <AlphaVantage health={health} />
        <Provenance health={health} now={now} />
      </div>
    </>
  );
}
