import { useState, type ReactNode } from "react";
import tokensCss from "../styles/tokens.css?raw";
import { contrastRatio } from "../lib/contrast";
import { formatCount, formatDay, formatFixed, nbsp } from "../lib/format";
import type { ThemePreference } from "../lib/theme";
import {
  Button,
  ChartSkeleton,
  EmptyState,
  ErrorState,
  Figure,
  Mark,
  Nb,
  Page,
  Plate,
  Prose,
  Seal,
  Skeleton,
  SourceBadge,
  Stat,
  Table,
  ThemeIcon,
  type Column,
} from "../ui";
import { LedgerStrip } from "./LedgerStrip";
import { LEDGER_ROWS, ledgerFinding, type LedgerRow } from "./ledger";
import { parseTokens, type TokenSet } from "./parseTokens";
import { SWATCH_CLASS, TOKEN_GROUPS } from "./tokenMeta";

const TOKENS = parseTokens(tokensCss);

/** A section of the page. The first one has no rule of its own: the page title's rule is right above it. */
function Section({ title, intro, children, first = false }: { title: string; intro?: ReactNode; children: ReactNode; first?: boolean }) {
  return (
    <Plate className={first ? "mt-12" : "mt-18 border-t border-ink pt-8"}>
      <h2 className="font-serif text-32 font-normal">{title}</h2>
      {intro ? <p className="mt-4 max-w-measure text-pretty text-ink-2">{typeof intro === "string" ? nbsp(intro) : intro}</p> : null}
      <div className="mt-8">{children}</div>
    </Plate>
  );
}

/** One state of one thing: a rule, its name, then the thing. Every state in a row gets the same frame. */
function State({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-t border-hair pt-6">
      <h3 className="text-17 font-semibold">{nbsp(title)}</h3>
      <div className="mt-4">{children}</div>
    </div>
  );
}

/* ---------------------------------------------------------------- type */

const SCALE: readonly { px: number; rem: string; lineHeight: string; role: string; cls: string; sample: ReactNode }[] = [
  { px: 76, rem: "4.75", lineHeight: "1.02", role: "Hero figure", cls: "font-serif text-76 pnum", sample: "3.77" },
  { px: 64, rem: "4", lineHeight: "1.04", role: "Figure", cls: "font-serif text-64 pnum", sample: "7,064" },
  { px: 44, rem: "2.75", lineHeight: "1.08", role: "Page title, verdict", cls: "font-serif text-44", sample: "On the 15 reports all three called, each stock’s own history is ahead." },
  { px: 32, rem: "2", lineHeight: "1.15", role: "Section title", cls: "font-serif text-32", sample: "What options had priced in" },
  { px: 24, rem: "1.5", lineHeight: "1.3", role: "Figure title", cls: "font-serif text-24", sample: "Locked before, scored after" },
  { px: 20, rem: "1.25", lineHeight: "1.45", role: "Lead", cls: "font-serif text-20 max-w-measure", sample: "Average miss in percentage points on the 15 reports that all three predicted." },
  { px: 17, rem: "1.0625", lineHeight: "1.6", role: "Body", cls: "font-sans text-17 max-w-measure", sample: "Four early reports have no model prediction and are left out, so the comparison is like for like. Nothing is ranked until 20 reports are in." },
  { px: 15, rem: "0.9375", lineHeight: "1.5", role: "Tables, interface", cls: "font-sans text-15", sample: "Thu, Nov 12, after close" },
  { px: 13, rem: "0.8125", lineHeight: "1.5", role: "Captions, source notes", cls: "font-sans text-13", sample: "SEC and Alpha Vantage agree on timing 92.6% of the time." },
  { px: 12, rem: "0.75", lineHeight: "1.4", role: "Axis labels, column heads", cls: "font-sans text-12 text-ink-3", sample: "Realized move, percentage points" },
];

/** A signed difference with a plus or a true minus. */
function signed(value: number): string {
  const text = formatFixed(value, 1);
  return value > 0 && text !== "0.0" ? `+${text}` : text;
}

function TypeSection() {
  return (
    <Section first title="Type" intro="Three families, each with one job: the serif speaks, the grotesk works, the mono identifies. Ten sizes in rem and nothing in between.">
      {/* Three specimens on one grid: the names share a baseline, the notes sit under them. */}
      <div className="grid items-baseline gap-x-8 gap-y-2 md:grid-flow-col md:grid-cols-3 md:grid-rows-2">
        <p className="border-t border-hair pt-4 font-serif text-24">Source Serif 4</p>
        <p className="max-w-measure-13 text-13 text-pretty text-ink-2">Verdict sentences, large figures, chapter titles. Regular weight; optical size follows the font size.</p>
        <p className="mt-6 border-t border-hair pt-4 font-sans text-24 md:mt-0">Hanken Grotesk</p>
        <p className="max-w-measure-13 text-13 text-pretty text-ink-2">Interface, body text, tables, chart text, dates and times.</p>
        <p className="mt-6 border-t border-hair pt-4 font-mono text-24 font-medium md:mt-0">NBIS 967fc73</p>
        <p className="max-w-measure-13 text-13 text-pretty text-ink-2">Tickers, commit hashes and file identifiers only.</p>
      </div>

      <ul className="mt-12 border-t border-ink">
        {SCALE.map((s) => (
          <li key={s.px} className="grid gap-x-8 gap-y-2 border-b border-hair py-6 md:grid-cols-3">
            <p className="text-13 text-ink-2">
              <span className="block font-semibold text-ink">
                {s.px}&nbsp;px, {s.rem}&nbsp;rem
              </span>
              {s.role}, line height {s.lineHeight}
            </p>
            <p className={`${s.cls} min-w-0 md:col-span-2`}>{s.sample}</p>
          </li>
        ))}
      </ul>

      <div className="mt-12 grid gap-x-8 gap-y-8 md:grid-cols-3">
        <div>
          <h3 className="text-17 font-semibold">Standalone figures are proportional</h3>
          <div className="mt-4 grid gap-y-1 font-serif text-32 pnum">
            <span>3.77</span>
            <span>4.12</span>
            <span>4.24</span>
          </div>
        </div>
        <div className="md:col-span-2">
          <h3 className="text-17 font-semibold">Figures in a column are tabular, with a true minus: the gap is realized minus options, in points</h3>
          <div className="mt-4">
            <Table<LedgerRow>
              caption="Realized move minus the options-implied move, in percentage points"
              rows={LEDGER_ROWS}
              rowKey={(r) => r.ticker}
              columns={[
                { id: "ticker", header: "Ticker", kind: "id", cell: (r) => r.ticker },
                { id: "gap", header: "Gap", kind: "num", cell: (r) => signed(r.realized - r.options) },
              ]}
            />
          </div>
        </div>
      </div>
    </Section>
  );
}

/* -------------------------------------------------------------- colour */

function ratioText(set: TokenSet, token: string): string | null {
  const color = set[token];
  const ground = set["bg"];
  return color && ground ? `${formatFixed(contrastRatio(color, ground), 1)}:1` : null;
}

function ThemePanel({ theme }: { theme: "light" | "dark" }) {
  const set = theme === "light" ? TOKENS.light : TOKENS.dark;
  return (
    <section aria-label={theme === "light" ? "Light theme palette" : "Dark theme palette"} className={`${theme === "light" ? "scope-light" : "scope-dark md:border-l-0"} min-w-0 border border-hair bg-bg p-6 text-ink md:p-8`}>
      <h3 className="font-serif text-24">{theme === "light" ? "Porcelain" : "Vault"}</h3>
      <p className="mt-1 text-13 text-pretty text-ink-2">{theme === "light" ? "Light theme" : "Dark theme, ink navy and never black"}</p>
      {TOKEN_GROUPS.map((group) => (
        <div key={group.title} className="mt-8">
          <h4 className="text-13 font-semibold text-ink-2">{group.title}</h4>
          <ul className="mt-3 grid gap-y-3">
            {group.tokens.map((t) => (
              <li key={t.token} className="flex min-w-0 items-center gap-4">
                <i className={`block size-12 shrink-0 border border-hair-strong ${SWATCH_CLASS[t.token] ?? ""}`} />
                <div className="min-w-0">
                  <p className="text-13 font-semibold">{t.name}</p>
                  <p className="text-12 text-ink-2 tnum">
                    {set[t.token]}
                    {t.ratio ? ` · ${ratioText(set, t.token) ?? ""}` : ""}
                  </p>
                  <p className="text-12 text-pretty text-ink-2">{t.use}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="mt-8">
        <h4 className="text-13 font-semibold text-ink-2">Shape repeats colour</h4>
        <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-13">
          <li className="flex items-center gap-2"><Mark kind="b0" />Baseline B0</li>
          <li className="flex items-center gap-2"><Mark kind="v0" />Model v0</li>
          <li className="flex items-center gap-2"><Mark kind="implied" />Options</li>
          <li className="flex items-center gap-2"><Mark kind="real" />Realized</li>
        </ul>
      </div>
      <p className="mt-8 max-w-measure-13 text-13 text-pretty text-alert">Alert text always comes with words: Could not load the ledger.</p>
    </section>
  );
}

function ColourSection() {
  return (
    <Section
      title="Colour"
      intro="Neutrals lean to ink blue and carry about nine tenths of any screen. Gilt means locked and nothing else. Claims are coloured; the outcome is ink. Ratios are WCAG contrast against each theme’s ground."
    >
      <div className="grid md:grid-cols-2">
        <ThemePanel theme="light" />
        <ThemePanel theme="dark" />
      </div>
    </Section>
  );
}

/* -------------------------------------------------------------- layout */

const STEPS: readonly { rem: string; px: number; cls: string }[] = [
  { rem: "0.25", px: 4, cls: "w-1" },
  { rem: "0.5", px: 8, cls: "w-2" },
  { rem: "0.75", px: 12, cls: "w-3" },
  { rem: "1", px: 16, cls: "w-4" },
  { rem: "1.5", px: 24, cls: "w-6" },
  { rem: "2", px: 32, cls: "w-8" },
  { rem: "3", px: 48, cls: "w-12" },
  { rem: "4.5", px: 72, cls: "w-18" },
  { rem: "7", px: 112, cls: "w-28" },
];

function LayoutSection() {
  return (
    <Section title="Spacing and layout" intro="Nine spacing steps. One page grid: a plate of at most 72 rem on every route, with text held to a 34 rem measure from its left edge. Side gutter at least 20 px.">
      <ul className="border-t border-ink">
        {STEPS.map((s) => (
          <li key={s.rem} className="flex items-center gap-4 border-b border-hair py-3">
            <p className="w-28 shrink-0 whitespace-nowrap text-13 text-ink-2 tnum">
              {s.rem}&nbsp;rem, {s.px}&nbsp;px
            </p>
            <i className={`block h-3 bg-ink ${s.cls}`} />
          </li>
        ))}
      </ul>
      <div className="mt-12 space-y-4">
        <div className="max-w-measure border border-control p-3 text-13 text-ink-2">Running text, at most 34&nbsp;rem</div>
        <div className="border border-control p-3 text-13 text-ink-2">Plate, at most 72&nbsp;rem, no radius</div>
      </div>
    </Section>
  );
}

/* ---------------------------------------------------------- primitives */

const NOW = Date.parse("2026-11-14T15:00:00Z");

const columns: readonly Column<LedgerRow>[] = [
  { id: "ticker", header: "Ticker", kind: "id", sample: "NBIS", cell: (r) => r.ticker },
  { id: "realized", header: "Realized", kind: "num", strong: true, sample: "16.8", cell: (r) => formatFixed(r.realized) },
  { id: "b0", header: "B0", kind: "num", sample: "10.4", cell: (r) => formatFixed(r.b0) },
  { id: "v0", header: "v0", kind: "num", sample: "12.2", cell: (r) => formatFixed(r.v0) },
  { id: "options", header: "Options", kind: "num", sample: "13.2", cell: (r) => formatFixed(r.options) },
  { id: "report", header: "Report", kind: "text", sample: "Thu, Nov 12, before open", cell: (r) => `${formatDay(r.date)}, ${r.session}` },
];

const wideColumns: readonly Column<LedgerRow>[] = [
  ...columns,
  { id: "gap", header: <>Gap to<br />options</>, kind: "num", sample: "+3.6", cell: (r) => signed(r.realized - r.options) },
  { id: "gap0", header: <>Gap to<br />B0</>, kind: "num", sample: "+6.4", cell: (r) => signed(r.realized - r.b0) },
  { id: "gap1", header: <>Gap to<br />v0</>, kind: "num", sample: "+4.6", cell: (r) => signed(r.realized - r.v0) },
];

const FIGURE_SOURCE = (
  <>
    Absolute move in percentage points for the four most recent scored reports. The realized move is measured on the reaction day:
    CSCO filed on Nov 12 after the close, so its reaction day is Nov 13.
  </>
);

const THEME_STATES: readonly ThemePreference[] = ["system", "light", "dark"];

/** The three theme states side by side, the selected one marked (pressed). The live toggle in the top bar cycles through them. */
function ThemeChoices() {
  const [value, setValue] = useState<ThemePreference>("system");
  const label: Record<ThemePreference, string> = { system: "System", light: "Light", dark: "Dark" };
  return (
    <div role="group" aria-label="Theme" className="flex flex-col items-start gap-2">
      {THEME_STATES.map((state) => (
        <Button
          key={state}
          aria-pressed={value === state}
          className="gap-2"
          onClick={() => {
            setValue(state);
          }}
        >
          <ThemeIcon preference={state} />
          {label[state]}
        </Button>
      ))}
    </div>
  );
}

function PrimitivesSection() {
  const [pressed, setPressed] = useState(true);
  return (
    <>
      <Section title="Controls" intro="Every control is at least 44 px high, has a visible focus ring and does not depend on hover.">
        <div className="grid gap-x-8 gap-y-8 md:grid-cols-3">
          <div className="md:col-span-2">
          <State title="Button">
            <div className="flex flex-wrap items-center gap-4">
              <Button>Default</Button>
              <Button
                aria-pressed={pressed}
                onClick={() => {
                  setPressed((p) => !p);
                }}
              >
                Pressed
              </Button>
              <Button disabled>Disabled</Button>
              <Button data-demo-focus>Focus ring</Button>
            </div>
          </State>
          </div>
          <State title="Theme toggle">
            <ThemeChoices />
            <p className="mt-4 max-w-measure-13 text-13 text-pretty text-ink-2">The selected state is pressed. The toggle in the top bar steps through the three and remembers your choice on this device.</p>
          </State>
        </div>
      </Section>

      <Section title="Stat" intro="A large serif figure with its unit and its label. The mark in front of a label says which entity it is.">
        <div className="grid gap-x-8 gap-y-12 md:grid-cols-3">
          <Stat value="3.77" unit="pts" label="Baseline B0" mark="b0" />
          <Stat value="4.12" unit="pts" label="Model v0" mark="v0" />
          <Stat value="4.24" unit="pts" label="Options" mark="implied" />
          <Stat value={formatCount(7064)} label={<>Reports from 101 companies, <Nb>2004 to 2026</Nb></>} />
          <Stat value="92.6" unit="%" label={<>SEC and Alpha Vantage agree on <Nb>timing</Nb></>} />
        </div>
      </Section>

      <Section title="Source badge and seal" intro="The badge says whether the figures are live or the offline copy and how old the data is, from the data’s own as-of time. The seal is the only use of gilt: a locked prediction and when it was locked.">
        <div className="grid gap-x-8 gap-y-8 md:grid-cols-3">
          <div className="md:col-span-2">
            <State title="Source badge">
              <div className="space-y-3">
                <SourceBadge source="live" dataAsOf="2026-11-13" generatedAt="2026-11-14T14:56:00Z" now={NOW} />
                <SourceBadge source="live" dataAsOf="2026-11-13" generatedAt="2026-11-14T12:30:00Z" now={NOW} />
                <SourceBadge source="last-live" dataAsOf="2026-11-13" generatedAt="2026-11-14T14:56:00Z" now={NOW} />
                <SourceBadge source="offline" dataAsOf="2026-11-12" generatedAt="2026-11-14T14:55:00Z" now={NOW} />
                <SourceBadge source="offline" dataAsOf="2026-11-12" generatedAt="2026-11-11T15:00:00Z" now={NOW} />
                <SourceBadge source="offline" dataAsOf={null} now={NOW} />
              </div>
            </State>
          </div>
          <State title="Seal">
            <Seal lockedAt="2026-11-12T01:42:43Z" />
          </State>
        </div>
      </Section>

      <Section title="Figure" intro="The title states a finding computed from the data. A plain line says how to read it. The source note says what was measured and where it came from. A loading, empty or error state keeps the frame and says things once.">
        <div className="space-y-12">
          <State title="Full">
            <Figure
              title={ledgerFinding(LEDGER_ROWS)}
              subtitle="Each row is one report. Marks show what each source predicted; the bar shows what happened."
              source={FIGURE_SOURCE}
              table={<Table caption="Predicted and realized moves in percentage points" columns={columns} rows={LEDGER_ROWS} rowKey={(r) => r.ticker} frozen={2} />}
              headingLevel={3}
            >
              <LedgerStrip rows={LEDGER_ROWS} />
            </Figure>
          </State>
          <State title="Loading">
            <Figure loading>
              <ChartSkeleton rows={LEDGER_ROWS.length} label="Loading the ledger chart" />
            </Figure>
          </State>
          <div className="grid gap-x-8 gap-y-12 md:grid-cols-3">
            <State title="Empty">
              <Figure state={<EmptyState title="No reports have been scored yet.">The first scored report arrives after the next company reports and its reaction day closes.</EmptyState>} />
            </State>
            <State title="Error">
              <Figure
                state={
                  <ErrorState title="Could not load the ledger." onRetry={() => undefined}>
                    The live API did not answer and there is no offline copy yet.
                  </ErrorState>
                }
              />
            </State>
          </div>
        </div>
      </Section>

      <Section title="Table" intro="Right-aligned tabular figures in columns of one width, the outcome in bold right after the ticker, tickers in the mono face. It scrolls inside its own container, keeps its first column in view and fades its edge while there is more to see.">
        <div className="space-y-12">
          <State title="Full">
            <Table caption="Predicted and realized moves in percentage points" columns={columns} rows={LEDGER_ROWS} rowKey={(r) => r.ticker} frozen={2} />
          </State>
          <State title="Many columns: where they do not fit, scroll sideways; the ticker and the outcome stay">
            <Table caption="Predicted and realized moves with differences, in percentage points" columns={wideColumns} rows={LEDGER_ROWS} rowKey={(r) => r.ticker} frozen={2} />
          </State>
          <State title="Stress case: a ten-character ticker (a layout test, not data; the figures are NBIS's)">
            <Table
              caption="A ledger row under a ten-character ticker"
              columns={columns}
              rows={LEDGER_ROWS.slice(0, 1).map((r) => ({ ...r, ticker: "WWWWWWWWWW" }))}
              rowKey={(r) => r.ticker}
              frozen={2}
            />
          </State>
          <State title="Loading">
            <Table caption="the ledger" columns={columns} rows={[]} rowKey={(r) => r.ticker} loadingRows={4} frozen={2} />
          </State>
          <State title="Empty">
            <Table caption="Ledger" columns={columns} rows={[]} rowKey={(r) => r.ticker} empty={<EmptyState title="No reports in this view." />} />
          </State>
        </div>
      </Section>

      <Section title="Skeleton, empty and error">
        <div className="grid gap-x-8 gap-y-12 md:grid-cols-3">
          <State title="Skeleton">
            <Skeleton lines={4} label="Loading the paragraph" />
          </State>
          <State title="Empty">
            <EmptyState title="This page is not built yet.">It will show the ledger once the data layer is connected.</EmptyState>
          </State>
          <State title="Error">
            <ErrorState title="Could not load the data." onRetry={() => undefined}>
              The server answered 502. Try again in a minute.
            </ErrorState>
          </State>
        </div>
      </Section>

      <Section title="Prose" intro="Running text is held to about 66 characters a line (34 rem). More space above a heading than below it.">
        <Prose className="mt-0">
          <p>
            Average miss in percentage points on the 15 reports that all three predicted. Four early reports have no model prediction and are left out, so the comparison is like for like. See the <a href="#main">top of this page</a>.
          </p>
          <h3>Rules the type follows</h3>
          <ul>
            <li>Source Serif 4 runs on its optical-size axis, so the same family is sturdy at 20&nbsp;px and sharp at 76&nbsp;px.</li>
            <li>Figures that line up in a column are tabular. A figure standing alone is proportional. Negative numbers use a true minus sign.</li>
            <li>Sentence case everywhere. No capitals with tracking. Weight changes mark hierarchy before size does.</li>
          </ul>
          <p>
            Tickers and hashes use the mono face: NBIS, <code>967fc73</code>.
          </p>
        </Prose>
      </Section>
    </>
  );
}

export function Styleguide() {
  return (
    <Page title="Styleguide" lead="Type, colour and every primitive in every state, set with the design book’s own sentences and figures.">
      <TypeSection />
      <ColourSection />
      <LayoutSection />
      <PrimitivesSection />
    </Page>
  );
}
