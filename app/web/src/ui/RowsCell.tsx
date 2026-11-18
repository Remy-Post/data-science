import { MISSING, formatCount } from "../lib/format";

/**
 * A dataset's row count for a table: the rows over all its files, and, when it is kept in more than one file, how many ("in 112 files") on
 * a line under it, so a total is never taken for one file's length. No count is a dash.
 */
export function RowsCell({ rows, files }: { rows: number | null; files: number }) {
  if (rows === null) return MISSING;
  return (
    <>
      {formatCount(rows)}
      {files > 1 ? <span className="block text-13 font-normal text-ink-2">in {formatCount(files)} files</span> : null}
    </>
  );
}
