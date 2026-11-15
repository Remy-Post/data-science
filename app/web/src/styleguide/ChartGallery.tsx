import type { ReactNode } from "react";
import { BaselineChart, LedgerStrip, RunningError, Scoreboard } from "../charts";
import { FIXTURES } from "../charts/fixtures";
import { Page, Plate } from "../ui";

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
  const { live, meta, validation, liveEdge, validationEdge } = FIXTURES;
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
    </Page>
  );
}
