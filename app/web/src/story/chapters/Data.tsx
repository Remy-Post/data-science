import { useMemo } from "react";
import { Link } from "react-router";
import { useApiResource } from "../../api";
import { formatCount } from "../../lib/format";
import { EmptyState, RowHead, Skeleton, Table, Prose, type Column } from "../../ui";
import { Chapter, Detail, Finding } from "../Chapter";
import { StoryFigure } from "../StoryFigure";
import { crossCheckSentence, dataLede, filingsSentence, mainSources, type SourceRow } from "../sentences";

const LIKE = "The history holds 7,018 earnings reports from 101 companies, 2004 to 2026.";

const columns = (): Column<SourceRow>[] => [
  { id: "dataset", header: "Dataset", kind: "text", cell: (r) => <RowHead main={r.label} sub={r.source ? [r.source] : []} /> },
  { id: "rows", header: "Rows", kind: "num", cell: (r) => (r.rows === null ? "–" : formatCount(r.rows)) },
];

/** The main sources in brief: what each is, where it comes from, how many rows. The data page has every one. */
function Sources({ rows }: { rows: readonly SourceRow[] }) {
  return (
    <div className="chapter-table">
      <p className="mb-3 text-15 font-semibold">Main sources</p>
      <Table caption="The main data sources" columns={columns()} rows={rows} rowKey={(r) => r.dataset} fit numCol="l" />
    </div>
  );
}

/** The history of earnings reports and where it comes from. */
export function Data() {
  return (
    <Chapter id="data">
      {(near) => <Body near={near} />}
    </Chapter>
  );
}

function Body({ near }: { near: boolean }) {
  const events = useApiResource("events", near);
  const health = useApiResource("health", near);
  const lede = events.data ? dataLede(events.data.data) : events.isError ? null : undefined;
  const sources = useMemo(() => mainSources(health.data?.data.provenance), [health.data]);
  const filings = filingsSentence(health.data?.data ?? null, events.data?.data ?? null);
  const crossCheck = crossCheckSentence(health.data?.data ?? null);
  return (
    <>
      <Finding text={lede} like={LIKE} label="Loading the finding" />
      <div className="chapter-figure">
        <StoryFigure kind="events" />
      </div>
      {health.data ? (
        <>
          {filings || crossCheck ? (
            <Prose className="chapter-prose">
              {filings ? <p>{filings}</p> : null}
              {crossCheck ? <p>{crossCheck}</p> : null}
            </Prose>
          ) : null}
          {sources.length > 0 ? <Sources rows={sources} /> : null}
        </>
      ) : health.isError ? (
        <EmptyState className="chapter-prose" title="The list of sources could not be loaded.">
          The <Link to="/health">data page</Link> lists every source when it can be reached.
        </EmptyState>
      ) : (
        <div className="chapter-prose">
          <Skeleton lines={4} label="Loading the sources" />
        </div>
      )}
      <Detail to="/health">Every source and how fresh it is</Detail>
    </>
  );
}
