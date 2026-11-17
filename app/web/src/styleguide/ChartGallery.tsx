import type { ReactNode } from "react";
import { BaselineChart, EventField, GapPath, GapPaths, ImpliedHeatmap, ImpliedHistory, LedgerStrip, RunningError, Scoreboard, TechSplit, TheBreak } from "../charts";
import { FIXTURES } from "../charts/fixtures";
import { Page, Plate } from "../ui";

/** A company's newest past report's price path. The fixtures it is used on have one. */
function newest(company: (typeof FIXTURES.companies)[keyof typeof FIXTURES.companies]) {
  const path = company.price_paths.paths[0];
  if (!path) throw new Error(`${company.ticker} has no price path in its fixture`);
  return path;
}

/** One chart on one fixture, in a plate, with a name the screenshots can find it by. */
function Demo({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <Plate className="mt-12 border-t border-hair pt-8">
      <div data-demo={id}>
        <h3 className="text-17 font-semibold">{title}</h3>
        {note ? <p className="mt-1 max-w-measure-15 text-15 text-pretty text-ink-2">{note}</p> : null}
        <div className="mt-6">{children}</div>
      </div>
    </Plate>
  );
}

function Group({ title, lede, children }: { title: string; lede: string; children: ReactNode }) {
  return (
    <section className="mt-18 border-t border-ink pt-8">
      <h2 className="font-serif text-32 font-normal">{title}</h2>
      <p className="mt-4 max-w-measure text-pretty text-ink-2">{lede}</p>
      {children}
    </section>
  );
}

/** Every chart on the real payload and on each hand-made edge case (docs/v1/CHARTS.md). Development and screenshot builds only. */
export function ChartGallery() {
  const { live, meta, validation, liveEdge, validationEdge, events, eventsEdge, surface, surfaceEdge, companies, companyEdge, breakLive, breakEdge } = FIXTURES;
  const sessions = meta.live_window.session_dates;
  return (
    <Page title="Charts" lead="The chart kit on the real payloads and on the edge cases, each inside its figure frame.">
      <Group title="Ledger strip" lede="How did each call compare with what happened?">
        <Demo id="ledger" title="The real payload" note="Nineteen scored reports from the live window.">
          <LedgerStrip live={live} sessions={meta.live_window.session_dates} headingLevel={3} />
        </Demo>
        {Object.entries(liveEdge).map(([name, payload]) => (
          <Demo key={name} id={`ledger-edge-${name}`} title={name}>
            <LedgerStrip live={payload} sessions={meta.live_window.session_dates} headingLevel={3} />
          </Demo>
        ))}
      </Group>
      <Group title="Scoreboard" lede="Who is closest so far, like for like?">
        <Demo id="scoreboard" title="The real payload">
          <Scoreboard live={live} headingLevel={3} />
        </Demo>
        {Object.entries(liveEdge).map(([name, payload]) => (
          <Demo key={name} id={`scoreboard-edge-${name}`} title={name}>
            <Scoreboard live={payload} headingLevel={3} />
          </Demo>
        ))}
      </Group>
      <Group title="Running error" lede="How has that changed as reports came in?">
        <Demo id="running" title="The real payload">
          <RunningError live={live} meta={meta} headingLevel={3} />
        </Demo>
        {Object.entries(liveEdge).map(([name, payload]) => (
          <Demo key={name} id={`running-edge-${name}`} title={name}>
            <RunningError live={payload} meta={meta} headingLevel={3} />
          </Demo>
        ))}
      </Group>
      <Group title="Error against the baseline" lede="Did any model beat the stock's own history?">
        <Demo id="baseline" title="The real payload">
          <BaselineChart validation={validation} headingLevel={3} />
        </Demo>
        {Object.entries(validationEdge).map(([name, payload]) => (
          <Demo key={name} id={`baseline-edge-${name}`} title={name}>
            <BaselineChart validation={payload} headingLevel={3} />
          </Demo>
        ))}
      </Group>
      <Group title="The break" lede="What happened on this company's earnings day, against what each source expected? The opening of the story.">
        <Demo id="break" title="The real reports, with provisional price paths" note="The prices and the typical-day size are derived from the project's own price files; the API does not send them yet.">
          <TheBreak live={breakLive} sessions={sessions} headingLevel={3} />
        </Demo>
        {Object.entries(breakEdge).map(([name, payload]) => (
          <Demo key={name} id={`break-edge-${name}`} title={name}>
            <TheBreak live={payload} sessions={sessions} headingLevel={3} />
          </Demo>
        ))}
      </Group>
      <Group title="Gap path" lede="What does an earnings day look like on a price chart?">
        <Demo id="gap" title="One report: Apple's newest" note="The real payload; the closes after the reaction day are not in the data yet.">
          <GapPath company={companies.AAPL.company} days={companies.AAPL.price_paths.days} path={newest(companies.AAPL)} asOf={companies.AAPL.data_as_of} headingLevel={3} />
        </Demo>
        <Demo id="gap-cisco" title="One report: Cisco's newest">
          <GapPath company={companies.CSCO.company} days={companies.CSCO.price_paths.days} path={newest(companies.CSCO)} asOf={companies.CSCO.data_as_of} headingLevel={3} />
        </Demo>
        <Demo id="gaps" title="Small multiples: Apple's last eight reports">
          <GapPaths company={companies.AAPL.company} days={companies.AAPL.price_paths.days} paths={companies.AAPL.price_paths.paths} asOf={companies.AAPL.data_as_of} headingLevel={3} />
        </Demo>
        <Demo id="gaps-nvidia" title="Small multiples: NVIDIA">
          <GapPaths company={companies.NVDA.company} days={companies.NVDA.price_paths.days} paths={companies.NVDA.price_paths.paths} asOf={companies.NVDA.data_as_of} headingLevel={3} />
        </Demo>
        <Demo id="gaps-arm" title="No earlier reports (Arm listed in 2023)">
          <GapPaths company={companies.ARM.company} days={companies.ARM.price_paths.days} paths={companies.ARM.price_paths.paths} asOf={companies.ARM.data_as_of} headingLevel={3} />
        </Demo>
        <Demo id="gaps-edge-missing" title="Missing days and an unknown typical day">
          <GapPaths company={companyEdge["Missing days and an unknown typical day"].company} days={companyEdge["Missing days and an unknown typical day"].price_paths.days} paths={companyEdge["Missing days and an unknown typical day"].price_paths.paths} headingLevel={3} />
        </Demo>
        <Demo id="gap-edge-one" title="One report only">
          <GapPaths company={companyEdge["One report"].company} days={companyEdge["One report"].price_paths.days} paths={companyEdge["One report"].price_paths.paths} headingLevel={3} />
        </Demo>
      </Group>
      <Group title="Event field" lede="What does the whole history look like?">
        <Demo id="events" title="The real payload" note="Every earnings report since 2004.">
          <EventField events={events} headingLevel={3} />
        </Demo>
        {Object.entries(eventsEdge).map(([name, payload]) => (
          <Demo key={name} id={`events-edge-${name}`} title={name}>
            <EventField events={payload} headingLevel={3} />
          </Demo>
        ))}
      </Group>
      <Group title="Technology against the rest" lede="Do technology names move more?">
        <Demo id="tech" title="The real payload">
          <TechSplit events={events} headingLevel={3} />
        </Demo>
        {Object.entries(eventsEdge).map(([name, payload]) => (
          <Demo key={name} id={`tech-edge-${name}`} title={name}>
            <TechSplit events={payload} headingLevel={3} />
          </Demo>
        ))}
      </Group>
      <Group title="Implied-move heatmap" lede="Where was the market expecting a move?">
        <Demo id="heat" title="The real payload" note="110 companies, every session with a snapshot so far.">
          <ImpliedHeatmap surface={surface} headingLevel={3} />
        </Demo>
        {Object.entries(surfaceEdge).map(([name, payload]) => (
          <Demo key={name} id={`heat-edge-${name}`} title={name}>
            <ImpliedHeatmap surface={payload} headingLevel={3} />
          </Demo>
        ))}
      </Group>
      <Group title="Implied history" lede="How much did options price in, day by day, around one company's report?">
        <Demo id="history" title="Cisco, which has reported" note="The real payload.">
          <ImpliedHistory company={companies.CSCO} headingLevel={3} />
        </Demo>
        <Demo id="history-nvidia" title="NVIDIA, which reports after the last session shown">
          <ImpliedHistory company={companies.NVDA} headingLevel={3} />
        </Demo>
        <Demo id="history-apple" title="Apple, with no report in the window">
          <ImpliedHistory company={companies.AAPL} headingLevel={3} />
        </Demo>
        {Object.entries(companyEdge)
          .filter(([name]) => /implied|report on the first/i.test(name))
          .map(([name, payload]) => (
            <Demo key={name} id={`history-edge-${name}`} title={name}>
              <ImpliedHistory company={payload} headingLevel={3} />
            </Demo>
          ))}
      </Group>
    </Page>
  );
}
