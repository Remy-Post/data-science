import { useId, useState } from "react";
import { useMinWidth } from "../../charts/useMinWidth";
import { sessionText } from "../../charts/parts";
import { formatDay } from "../../lib/format";
import { useCurrentYear } from "../../lib/clock";
import { joinNote, laterThanTable, OPEN_ROWS, pastReportsLead, pastRows, type LockedReport, type PastEvent, type PastRow } from "../../lib/companyView";
import { Button, RowHead, Section, Table, type Column } from "../../ui";
import { TableNote } from "../pageTables";

/**
 * The table's columns. The day is the day the move happened (a report that did not come out at the company's usual time says so under it); its year is the group
 * label above it. Typical day is optional: it is left out where there is no room (nothing scrolls sideways), and "Times typical" carries it.
 */
function columns(withTypical: boolean): Column<PastRow>[] {
  return [
    { id: "day", header: "Day", kind: "text", cell: (r) => <RowHead main={formatDay(r.event.reaction_day)} sub={[r.unusual ? `reported ${sessionText(r.unusual)}` : null]} /> },
    { id: "move", header: "Move", kind: "num", strong: true, cell: (r) => r.move },
    ...(withTypical ? ([{ id: "typical", header: "Typical day", kind: "num", cell: (r) => r.typical }] satisfies Column<PastRow>[]) : []),
    { id: "times", header: "Times typical", kind: "num", cell: (r) => r.times },
  ];
}

/**
 * "Past reports": every report in the data, newest first and grouped by year (a day never appears without its year), the latest twelve open
 * and the rest behind "All {n} reports", which extends the same table (so the columns stay in line) and then offers to fold it back. The table is
 * as wide as its content, not stretched across the page.
 */
export function PastReports({ events, live }: { events: readonly PastEvent[]; live: readonly Pick<LockedReport, "reaction_day">[] }) {
  const year = useCurrentYear();
  const [all, setAll] = useState(false);
  const withTypical = useMinWidth(480);
  const tableId = useId();
  const rows = pastRows(events);
  const shown = all ? rows : rows.slice(0, OPEN_ROWS);
  const joining = joinNote(laterThanTable(events, live), year);
  return (
    <Section title="Past reports" lead={pastReportsLead(events)} className="">
      <div id={tableId}>
        <Table
          caption="Each past earnings report by year: the day the move happened, the move, the typical day before it and how many typical days the move was"
          columns={columns(withTypical)}
          rows={shown}
          rowKey={(r) => r.event.report_date + r.event.reaction_day}
          groupBy={(r) => r.year}
          fit
          gutter
        />
      </div>
      {rows.length > OPEN_ROWS ? (
        <div className="mt-4">
          {/* The table changes under the button: say so, politely, for a screen reader. */}
          <p role="status" className="sr-only">
            {all ? `Showing all ${rows.length} reports.` : `Showing the latest ${OPEN_ROWS} reports.`}
          </p>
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
        The move is the change in the close from the last session before the report to the first session after it. A typical day is the standard deviation of the stock’s daily moves over the 20 sessions before the report; “Times typical” is the move divided by it.{joining ? ` ${joining}` : ""}
      </TableNote>
    </Section>
  );
}
