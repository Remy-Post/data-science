// Live view: where the live window stands, the running score, every registered report and the reports still to come.
import { useMemo, type CSSProperties } from "react";
import { DotStrip, Legend } from "../components/Marks";
import { DASH, dateTimeUtc, pct, sessionWord, weekday } from "../format";
import type { LiveEvent, LiveSection, UpcomingReport } from "../types";

/**
 * Shared scale for the dot strips: 0 to the largest value shown, rounded up to a whole percent. One scale for
 * every row so the strips compare across rows; whole percents so the axis label is a round number; at least 1%
 * so an empty table or all-zero values never make DotStrip divide by zero.
 */
function stripMax(events: LiveEvent[]): number {
  let m = 0;
  for (const e of events) {
    for (const v of [...Object.values(e.predictions), e.implied, e.realized]) {
      if (v != null && v > m) m = v;
    }
  }
  return Math.max(0.01, Math.ceil(m * 100) / 100);
}

/**
 * The "Live window" panel: how far through the window's trading sessions the live test is. `sessions_done`
 * counts sessions strictly before today (New York), so "Session N of M" names the one under way or, on a
 * weekend or holiday, the next. An empty window shows an empty meter instead of dividing by zero.
 */
function Window({ live }: { live: LiveSection }) {
  const w = live.window;
  const done = Math.min(w.sessions_done, w.sessions);
  // ISO dates compare correctly as strings.
  const before = w.today < w.start;
  const closed = done >= w.sessions;
  const headline = before ? "Window opens soon" : closed ? "Window closed" : `Session ${done + 1} of ${w.sessions}`;
  const detail = before
    ? `${w.start} to ${w.end}, ${w.sessions} sessions`
    : `${w.start} to ${w.end}. ${done} of ${w.sessions} sessions done.`;
  return (
    <section className="panel panel-window" aria-labelledby="h-window">
      <h2 id="h-window">Live window</h2>
      <p className="big">{headline}</p>
      <p className="muted">{detail}</p>
      <div className="meter" role="img" aria-label={`${done} of ${w.sessions} sessions done`}>
        <div className="meter-fill" style={{ width: `${(done / Math.max(1, w.sessions)) * 100}%` }} />
      </div>
    </section>
  );
}

/**
 * Mean absolute error of B0, v0 and the options-implied move on the reports scored so far. Display only: the
 * official scoring is the scorer's job (see app/api/data.py). Two decimals, because the three differ little
 * (format.ts).
 */
function Score({ live }: { live: LiveSection }) {
  const s = live.score;
  const rows: { key: string; label: string; cls: string }[] = [
    { key: "B0", label: "B0", cls: "sw-b0" },
    { key: "v0", label: "v0", cls: "sw-v0" },
    { key: "implied", label: "Implied move", cls: "sw-implied" },
  ];
  return (
    <section className="panel panel-score" aria-labelledby="h-score">
      <h2 id="h-score">Score so far</h2>
      {s.n_scored === 0 ? (
        <p>
          No report scored yet.
          <span className="muted"> {s.n_registered} registered.</span>
        </p>
      ) : (
        <>
          <table className="plain">
            <caption className="sr-only">Mean absolute error on the reports scored so far</caption>
            <thead>
              <tr>
                <th scope="col">Mean absolute error</th>
                <th scope="col" className="num">MAE</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row">
                    <span className={`sq ${r.cls}`} aria-hidden="true" />
                    {r.label}
                  </th>
                  <td className="num">{pct(s.mae[r.key], 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted">
            On {s.n_scored} of {s.n_registered} registered reports with a realized move. Display only; the
            official scoring is the scorer&rsquo;s job.
          </p>
        </>
      )}
    </section>
  );
}

/** "bar missing" is styled as a warning: it means data is late, not just that the report is still to come. */
function statusClass(s: LiveEvent["status"]): string {
  return s === "scored" ? "st-scored" : s === "bar missing" ? "st-warn" : "st-pending";
}

/**
 * The "Reports" table, newest report first (the API's order), with one dot strip per row on a shared scale.
 * Below the laptop width the `stack until-laptop` table turns into cards, each cell labelled by its data-label
 * attribute. laptop.css reads `--rows` to stretch the rows so a short table fills its panel (the CSSProperties
 * cast is needed because custom properties are not in its type).
 */
function Events({ live }: { live: LiveSection }) {
  const events = live.events;
  const max = useMemo(() => stripMax(events), [events]);
  return (
    <section className="panel panel-events" aria-labelledby="h-events">
      <div className="panel-head">
        <h2 id="h-events">Reports</h2>
        <p className="muted">
          {live.score.n_registered} registered, {live.score.n_scored} scored
        </p>
      </div>
      <Legend scaleMax={max} />
      <p className="muted note">
        Predictions are committed before each release; the realized move is |adj close on the reaction day /
        pre-close - 1|.
      </p>
      {events.length === 0 ? (
        <p className="empty">No predictions registered yet.</p>
      ) : (
        <div className="scroll">
          <table className="stack until-laptop events" style={{ "--rows": events.length } as CSSProperties}>
            <caption className="sr-only">Registered predictions per report, newest report first</caption>
            <thead>
              <tr>
                <th scope="col" className="c-ticker">Ticker</th>
                <th scope="col" className="c-report">Report</th>
                <th scope="col" className="c-session">Session</th>
                <th scope="col" className="c-reaction">Reaction day</th>
                <th scope="col" className="num c-b0">B0</th>
                <th scope="col" className="num c-v0">v0</th>
                <th scope="col" className="num c-implied">Implied</th>
                <th scope="col" className="num c-realized">Realized</th>
                <th scope="col" className="c-status">Status</th>
                <th scope="col" className="c-strip">
                  <span className="sr-only">Scale 0 to {(max * 100).toFixed(0)} percent</span>
                  <span className="axis-labels" aria-hidden="true">
                    <span>0</span>
                    <span>{(max * 100).toFixed(0)}%</span>
                  </span>
                </th>
                <th scope="col" className="c-registered">Registered</th>
                <th scope="col" className="c-notes">Notes</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={`${e.ticker}-${e.report_date}`}>
                  <th scope="row" className="c-ticker lead">{e.ticker}</th>
                  <td className="c-report" data-label="Report">{e.report_date}</td>
                  <td className="c-session" data-label="Session">{sessionWord(e.expected_session)}</td>
                  <td className="c-reaction" data-label="Reaction day">{e.expected_reaction_day}</td>
                  <td className="num c-b0" data-label="B0">{pct(e.predictions["B0"])}</td>
                  <td className="num c-v0" data-label="v0">{pct(e.predictions["v0"])}</td>
                  <td className="num c-implied" data-label="Implied">{pct(e.implied)}</td>
                  <td className="num c-realized" data-label="Realized">{pct(e.realized)}</td>
                  <td className={`c-status ${statusClass(e.status)}`}>{e.status}</td>
                  <td className="c-strip"><DotStrip event={e} max={max} /></td>
                  <td className="c-registered" data-label="Registered">{dateTimeUtc(e.registered_at_utc)}</td>
                  <td className="c-notes muted" data-label="Notes">{e.notes || DASH}</td>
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
 * Upcoming reports grouped by report date, oldest day first; within a day pre-market before after-close (the
 * order of the releases), then by ticker.
 */
function groupByDate(rows: UpcomingReport[]): [string, UpcomingReport[]][] {
  // Anything else (intraday, an unknown value) goes last.
  const order = (s: string) => (s === "pre_market" ? 0 : s === "after_close" ? 1 : 2);
  const map = new Map<string, UpcomingReport[]>();
  for (const r of rows) {
    const list = map.get(r.report_date);
    if (list) list.push(r);
    else map.set(r.report_date, [r]);
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([d, list]) => [d, [...list].sort((a, b) => order(a.expected_session) - order(b.expected_session) || a.ticker.localeCompare(b.ticker))]);
}

/**
 * The next reports from `live.upcoming` (the server returns at most 40), each marked once its predictions are
 * registered. "Today" is the window's New York date, not the browser's.
 */
function Upcoming({ live }: { live: LiveSection }) {
  const groups = useMemo(() => groupByDate(live.upcoming), [live.upcoming]);
  return (
    <section className="panel panel-upcoming" aria-labelledby="h-upcoming">
      <div className="panel-head">
        <h2 id="h-upcoming">Upcoming reports</h2>
        <p className="muted">{live.upcoming.length} next</p>
      </div>
      {groups.length === 0 ? (
        <p className="empty">No further reports in the window.</p>
      ) : (
        <div className="scroll">
          {groups.map(([date, rows]) => (
            <div className="day" key={date}>
              <h3>
                {date} <span className="muted">{weekday(date)}{date === live.window.today ? ", today" : ""}</span>
              </h3>
              <ul className="reports">
                {rows.map((r) => (
                  <li key={r.ticker}>
                    <span className="tk">{r.ticker}</span>
                    <span className="muted sess">{sessionWord(r.expected_session)}</span>
                    <span className={r.registered ? "reg" : "muted"}>{r.registered ? "registered" : "not yet"}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** The Live view. Display only: the page never registers or edits a prediction. */
export function Live({ live }: { live: LiveSection }) {
  return (
    <>
      <Window live={live} />
      <Score live={live} />
      <Events live={live} />
      <Upcoming live={live} />
    </>
  );
}
