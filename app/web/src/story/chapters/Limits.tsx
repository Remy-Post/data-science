import { useMemo } from "react";
import { Link } from "react-router";
import { asOfPrefix } from "../../lib/format";
import { Prose, Skeleton } from "../../ui";
import { useChapterResource } from "../useChapterData";
import { Detail } from "../Chapter";
import { limits, splitLead } from "../sentences";

/** A limit: its lead phrase in medium weight (after any "As of {day}: "), then the size. */
function Limit({ text }: { text: string }) {
  const { dated, lead, rest } = splitLead(text);
  return (
    <>
      {dated}
      <span className="font-medium">{lead}</span>
      {rest ? ` ${rest}` : null}
    </>
  );
}

/** The body of the chapter. Its words are in the page from the first render; the payloads behind its computed sentences are asked for when the chapter is near. */
export function LimitsBody() {
  const live = useChapterResource("live");
  const meta = useChapterResource("meta");
  const health = useChapterResource("health");
  const surface = useChapterResource("surface");
  const queries = [live, meta, health, surface];
  const settled = queries.every((q) => !q.isPending);
  const list = useMemo(() => limits({ asOf: live.data ? asOfPrefix(live.data.source, live.data.generatedAt) : "", live: live.data?.data ?? null, meta: meta.data?.data ?? null, health: health.data?.data ?? null, surface: surface.data?.data ?? null }), [live.data, meta.data, health.data, surface.data]);
  return (
    <>
      <p className="chapter-finding">These are the main reasons to hold the results loosely, each with its size where the data can measure it.</p>
      <Prose className={settled && list.length > 0 ? "chapter-prose" : "chapter-prose story-pending-limits"}>
        {settled ? (
          list.length > 0 ? (
            <ul>
              {list.map((l) => (
                <li key={l.id}>
                  <Limit text={l.text} />
                </li>
              ))}
            </ul>
          ) : (
            <p>
              The sizes could not be loaded. The <Link to="/health">data page</Link> lists what is missing or out of date when it can be reached.
            </p>
          )
        ) : (
          <Skeleton lines={5} label="Loading the limits" />
        )}
      </Prose>
      <Detail to="/health">What is missing or out of date, source by source</Detail>
    </>
  );
}
