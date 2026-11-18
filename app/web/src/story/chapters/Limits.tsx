import { useMemo } from "react";
import { Link } from "react-router";
import { useApiResource } from "../../api";
import { Prose, Skeleton } from "../../ui";
import { Chapter, Detail } from "../Chapter";
import { limits } from "../sentences";

/** What limits the results, each with its size where the payloads can measure it. */
export function Limits() {
  return (
    <Chapter id="limits">
      {(near) => <Body near={near} />}
    </Chapter>
  );
}

function Body({ near }: { near: boolean }) {
  const live = useApiResource("live", near);
  const meta = useApiResource("meta", near);
  const health = useApiResource("health", near);
  const surface = useApiResource("surface", near);
  const queries = [live, meta, health, surface];
  const settled = queries.every((q) => !q.isPending);
  const list = useMemo(() => limits({ live: live.data?.data ?? null, meta: meta.data?.data ?? null, health: health.data?.data ?? null, surface: surface.data?.data ?? null }), [live.data, meta.data, health.data, surface.data]);
  return (
    <>
      <p className="chapter-finding">These are the main reasons to hold the results loosely, each with its size where the data can measure it.</p>
      <Prose className="chapter-prose">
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
