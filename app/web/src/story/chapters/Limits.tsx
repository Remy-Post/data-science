import { useMemo } from "react";
import { Link } from "react-router";
import { useApiResource } from "../../api";
import { Prose, Skeleton } from "../../ui";
import { Detail } from "../Chapter";
import { limits } from "../sentences";

/** The body of the chapter: loaded when the chapter is near, so its payloads are asked for then. */
export default function Body() {
  const live = useApiResource("live");
  const meta = useApiResource("meta");
  const health = useApiResource("health");
  const surface = useApiResource("surface");
  const queries = [live, meta, health, surface];
  const settled = queries.every((q) => !q.isPending);
  const list = useMemo(() => limits({ live: live.data?.data ?? null, meta: meta.data?.data ?? null, health: health.data?.data ?? null, surface: surface.data?.data ?? null }), [live.data, meta.data, health.data, surface.data]);
  return (
    <>
      <p className="chapter-finding">These are the main reasons to hold the results loosely, each with its size where the data can measure it.</p>
      <Prose className={settled ? "chapter-prose" : "chapter-prose story-pending-limits"}>
        {settled ? (
          list.length > 0 ? (
            <ul>
              {list.map((l) => (
                <li key={l.id}>{l.text}</li>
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
