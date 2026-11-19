import { createContext, useContext } from "react";
import { useApiResource, type PayloadOf, type ResourceName } from "../api";
import { useLoadAll } from "./LoadAll";

/** Whether the chapter is near the screen (or everything is loading): the payloads behind its sentences are asked for then. */
export const ChapterNear = createContext(false);

/** A payload for a chapter's sentences, asked for when the chapter is near (or all of the story loads); until then it is pending, not failed. */
export function useChapterResource<N extends ResourceName>(name: N) {
  const near = useContext(ChapterNear);
  const all = useLoadAll();
  return useApiResource<N>(name, near || all);
}

export type { PayloadOf };
