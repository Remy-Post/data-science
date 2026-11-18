import type { ReactNode } from "react";
import { RowHead, type Column } from "../../ui";
import { PageTable } from "../pageTables";

/** A column's tone for a state word: late is the alert colour, always with its word. */
export const stateClass = (state: string): string => (state === "late" || state === "skipped" ? "font-semibold text-alert" : state === "unknown" ? "font-medium text-ink-2" : "font-medium text-ink");

type Fact = { id: string; label: ReactNode; value: ReactNode; sub?: readonly ReactNode[] };

/**
 * A measure and its value, one row each, for a handful of counts (the data page has no charts). The label is the row
 * header; the value is right-aligned in tabular figures. `sub` is a 12px line under the label for a list or a file name.
 */
export function FactTable({ caption, facts, heads = ["Measure", "Value"], empty }: { caption: string; facts: readonly Fact[]; heads?: readonly [string, string]; empty?: ReactNode }) {
  const columns: Column<Fact>[] = [
    { id: "label", header: heads[0], cell: (f) => <RowHead main={f.label} sub={f.sub ?? []} /> },
    { id: "value", header: heads[1], kind: "num", wide: true, cell: (f) => f.value },
  ];
  return <PageTable caption={caption} columns={columns} rows={facts} rowKey={(f) => f.id} {...(empty ? { empty } : {})} />;
}
