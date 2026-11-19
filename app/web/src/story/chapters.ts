/** The story's chapters in page order: the anchor each one has and the name the chapter list shows. The opening has no title of its own (the page title is the question). */
export const CHAPTERS = [
  { id: "verdict", label: "The verdict" },
  { id: "question", label: "The question" },
  { id: "data", label: "The data" },
  { id: "market", label: "The market’s guess" },
  { id: "models", label: "The models" },
  { id: "held-up", label: "What held up" },
  { id: "live-test", label: "The live test" },
  { id: "limits", label: "Limits" },
] as const;

export type ChapterId = (typeof CHAPTERS)[number]["id"];

export const CHAPTER_IDS: readonly string[] = CHAPTERS.map((c) => c.id);

/** The label of a chapter, for its heading: the chapter list and the heading say the same words. */
export const chapterLabel = (id: ChapterId): string => CHAPTERS.find((c) => c.id === id)?.label ?? id;

/** The one well-known company the question chapter shows: its largest move among its last eight reports. */
export const STORY_TICKER = "NVDA";
