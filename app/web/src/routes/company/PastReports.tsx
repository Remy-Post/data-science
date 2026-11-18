import { useId, useState } from "react";
import { useMinWidth } from "../../charts/useMinWidth";
import { sessionText } from "../../charts/parts";
import { formatDay } from "../../lib/format";
import { OPEN_ROWS, pastReportsLead, pastRows, type PastEvent, type PastRow } from "../../lib/companyView";
import { Button, RowHead, Section, type Column } from "../../ui";
import { PageTable, TableNote } from "../pageTables";

/** The table's columns. Typical day is optional: it is left out where there is no room (nothing scrolls sideways), and "Times typical" carries it. */
function columns(withTypical: boolean): Column<PastRow>[] {
  return [
    { id: "report", header: "Report", kind: "text", cell: (r) => <RowHead main={formatDay(r.event.report_date)} sub={[sessionText(r.event.session)]} /> },
    { id: "move", header: "Move", kind: "num", strong: true, cell: (r) => r.move },
    ...(withTypical ? ([{ id: "typical", header: "Typical day", kind: "num", cell: (r) => r.typical }] satisfies Column<PastRow>[]) : []),
    { id: "times", header: "Times typical", kind: "num", cell: (r) => r.times },
  ];
}

/**
 * "Past reports": every report in the data, newest first, the latest twelve open and the rest behind "All {n} reports", which
 * extends the same table (so the columns stay in line) and then offers to fold it back.
 */
export function PastReports({ events }: { events: readonly PastEvent[] }) {
  const [all, setAll] = useState(false);
  const withTypical = useMinWidth(480);
  const tableId = useId();
  const rows = pastRows(events);
  const shown = all ? rows : rows.slice(0, OPEN_ROWS);
  return (
    <Section title="Past reports" lead={pastReportsLead(events)} className="">
      <div id={tableId}>
        <PageTable caption="Each past earnings report: the day, the move, the typical day before it and how many typical days the move was" columns={columns(withTypical)} rows={shown} rowKey={(r) => r.event.report_date + r.event.reaction_day} />
      </div>
      {rows.length > OPEN_ROWS ? (
        <div className="mt-4">
          <Button
            aria-expanded={all}
            aria-controls={tableId}
            onClick={() => {
              setAll((v) => !v);
            }}
          >
            {all ? `Only the latest ${OPEN_ROWS}` : `All ${rows.length} reports`}
          </Button>
        </div>
      ) : null}
      <TableNote>
        The move is the change in the close from the last session before the report to the first session after it. A typical day is the standard deviation of the stock’s daily moves over the 20 sessions before the report; “Times typical” is the move divided by it.
      </TableNote>
    </Section>
  );
}
