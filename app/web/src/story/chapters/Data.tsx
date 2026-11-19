import { useMemo } from "react";
import { Link } from "react-router";
import { EmptyState, RowHead, Skeleton, Table, Prose, type Column } from "../../ui";
import { MISSING, formatCount } from "../../lib/format";
import { Detail, Finding } from "../Chapter";
import { useChapterResource } from "../useChapterData";
import { StoryFigure } from "../StoryFigure";
import { crossCheckSentence, dataLede, filingsSentence, mainSources, type SourceRow } from "../sentences";
import { LIKE } from "../like";


const columns = (): Column<SourceRow>[] => [
  { id: "dataset", header: "Dataset", kind: "text", cell: (r) => <RowHead main={r.label} sub={r.source ? [r.source] : []} /> },
  { id: "rows", header: "Rows on file", kind: "num", cell: (r) => (r.rows === null ? MISSING : formatCount(r.rows)) },
  { id: "files", header: "Files", kind: "num", cell: (r) => formatCount(r.files) },
];

/** The main sources in brief: what each is, where it comes from, how many rows in how many files. The data page has every one. */
function Sources({ rows }: { rows: readonly SourceRow[] }) {
  return (
    <div className="chapter-table">
      <p className="mb-3 text-15 font-semibold">Main sources</p>
      <Table caption="The main data sources" columns={columns()} rows={rows} rowKey={(r) => r.dataset} fit numCol="l" />
    </div>
  );
}

/** The body of the chapter. Its words are in the page from the first render; the payloads behind its computed sentences are asked for when the chapter is near. */
export function DataBody() {
  const events = useChapterResource("events");
  const health = useChapterResource("health");
  const lede = events.data ? dataLede(events.data.data) : events.isError ? null : undefined;
  const sources = useMemo(() => mainSources(health.data?.data.provenance), [health.data]);
  const filings = filingsSentence(health.data?.data ?? null, events.data?.data ?? null);
  const crossCheck = crossCheckSentence(health.data?.data ?? null);
  return (
    <>
      <Finding text={lede} like={LIKE.data} />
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
        <EmptyState className="chapter-prose story-pending-sources" title="The list of sources could not be loaded.">
          The <Link to="/health">data page</Link> lists every source when it can be reached.
        </EmptyState>
      ) : (
        <div className="chapter-prose story-pending-sources">
          <Skeleton lines={4} label="Loading the sources" />
        </div>
      )}
      <Detail to="/health">Every source and how fresh it is</Detail>
    </>
  );
}
