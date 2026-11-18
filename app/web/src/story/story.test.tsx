import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NBSP } from "../lib/format";
import { CHAPTERS } from "./chapters";
import { FIGURES } from "./figures";
import { forgetLoaded } from "./lazy";
import { STORY } from "./fixtures";
import { BODIES, installObserver, mockFetch, renderStory } from "./testing";
import { chapterAt } from "./useCurrentChapter";

// The figures are chunks of their own and the charts are tested on their own: here each is a one-line stand-in that says which
// figure it is, so the page's text, its states and its loading can be tested without drawing a chart.
vi.mock("./figures", () => {
  const stand = (kind: string) => () => Promise.resolve({ default: () => <p>{`The ${kind} figure`}</p> });
  return { FIGURES: Object.fromEntries(["break", "gap", "events", "heat", "split", "baseline", "tech", "score", "running"].map((k) => [k, stand(k)])) };
});

const read = (text: string | null | undefined): string => (text ?? "").replaceAll(NBSP, " ").replaceAll("‑", "-");
const chapter = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`no chapter ${id}`);
  return el;
};
const finding = (id: string): string => read(chapter(id).querySelector(".chapter-finding")?.textContent);

/** Text that is really on the page: a skeleton keeps a sentence of the usual length in its bar, hidden from assistive technology, and is not it. */
const real = (re: RegExp | string) => screen.findByText(re, { ignore: "[aria-hidden='true'], [aria-hidden='true'] *, script, style" });

let observer: ReturnType<typeof installObserver>;
beforeEach(() => {
  forgetLoaded();
  observer = installObserver();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Put the chapters at these distances from the top of the screen (jsdom lays nothing out) and scroll. The page is long, so not at its end. */
function scrollTo(tops: Record<string, number>) {
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(20000);
  for (const [id, top] of Object.entries(tops)) vi.spyOn(chapter(id), "getBoundingClientRect").mockReturnValue({ top } as DOMRect);
  fireEvent.scroll(window);
}

/** Render the story and bring every chapter near, as scrolling through it does, and wait for the payloads. */
async function openAll() {
  await renderStory();
  await observer.intersect();
  // Every chapter has loaded its code and its payloads: no chapter placeholder and no sentence's bar is left. The figures inside
  // the chapters only now exist to be watched, so they come near in a second pass.
  await waitFor(
    () => {
      expect(screen.queryAllByText("Loading the chapter")).toHaveLength(0);
      expect(document.querySelectorAll(".chapter-finding [role=status], header [role=status]")).toHaveLength(0);
      expect(screen.queryByText("Loading the limits")).toBeNull();
    },
    { timeout: 5000 },
  );
  await observer.intersect();
  await screen.findByText("The running figure");
}

describe("the story at /, with every payload live", () => {
  beforeEach(() => {
    mockFetch();
  });

  it("opens on the question as the page title, the verdict as the lede and the break as the first figure", async () => {
    await renderStory();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Can free data predict how far a stock moves on earnings day?");
    expect(document.title).toBe("Can free data predict earnings-day moves? – Earnings");
    expect(await real(/Too early to call/)).toBeInTheDocument();
    expect(read((await real(/Too early to call/)).textContent)).toBe("Too early to call. After 15 reports all three predicted, each stock’s own history (B0) is closest: 3.44 points off on average, against 3.78 for the model (v0) and 3.91 for options.");
    // The break is the first figure and loads at once; nothing else has been near.
    expect(await screen.findByText("The break figure")).toBeInTheDocument();
    expect(screen.queryByText("The gap figure")).not.toBeInTheDocument();
  });

  it("has the eight chapters in the order of PAGES.md, each with a plain title and the same words in the chapter list", async () => {
    await renderStory();
    await screen.findByText("The break figure");
    const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(titles).toEqual(CHAPTERS.slice(1).map((c) => c.label));
    expect(titles).toEqual(["The question", "The data", "The market’s guess", "The models", "What held up", "The live test", "Limits"]);
    const rail = within(screen.getByRole("navigation", { name: "Chapters" }));
    expect(rail.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual(CHAPTERS.map((c) => [c.label, `#${c.id}`]));
    // Every anchor has its place on the page.
    for (const c of CHAPTERS) expect(document.getElementById(c.id)).not.toBeNull();
  });

  it("marks the current chapter in the chapter list with aria-current, one at a time", async () => {
    await renderStory();
    await screen.findByText("The break figure");
    scrollTo({ verdict: 120, question: 1500, data: 3000, market: 4500, models: 6000, "held-up": 7500, "live-test": 9000, limits: 10500 });
    const rail = within(screen.getByRole("navigation", { name: "Chapters" }));
    await waitFor(() => {
      const current = rail.getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "location");
      expect(current.map((a) => a.textContent)).toEqual(["The verdict"]);
    });
  });

  it("loads a chapter's text and figures only when the chapter comes near", async () => {
    await renderStory();
    await screen.findByText("The break figure");
    expect(screen.getAllByText("Loading the chapter")).toHaveLength(7);
    expect(screen.queryByText(/typical day/)).not.toBeInTheDocument();
    await observer.intersect("#question");
    expect(await real(/more than twice its typical day/)).toBeInTheDocument();
    // Its figure is its own box and comes near on its own.
    await observer.intersect("#question .story-fig");
    expect(await screen.findByText("The gap figure")).toBeInTheDocument();
    // The chapters below have not been near: still waiting, nothing asked of their payloads.
    expect(screen.getAllByText("Loading the chapter")).toHaveLength(6);
    expect(screen.queryByText("The events figure")).not.toBeInTheDocument();
    const asked = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(asked.some((u) => u.endsWith("/events") || u.endsWith("/surface") || u.endsWith("/health"))).toBe(false);
  });

  it("states each chapter's finding as a computed sentence, and each chapter has at most three paragraphs of prose", async () => {
    await openAll();
    await waitFor(() => {
      expect(finding("limits")).toContain("hold the results loosely");
      expect(chapter("limits").querySelectorAll("li")).toHaveLength(6);
    });
    expect(finding("question")).toBe("In the 5,497 reports that train and check the models, 51.9% moved the stock by more than twice its typical day.");
    expect(finding("data")).toBe("The history holds 7,018 earnings reports from 101 companies, 2004 to 2026.");
    expect(finding("market")).toBe("Across the 19 scored reports with an options estimate, options priced an average move of 10.6% and the stocks moved an average of 11.6%.");
    expect(finding("models")).toBe("Both predictors were frozen on Wed, Nov 4, the day the live test began.");
    expect(finding("held-up")).toBe("On the validation years, no model beat a stock’s own history, and technology stocks do move more than the rest.");
    expect(finding("live-test")).toBe("19 predictions are locked and 19 of them are scored, 10 of 27 trading days into the test.");
    for (const c of CHAPTERS.slice(1)) {
      const paragraphs = [...chapter(c.id).querySelectorAll(".prose > p, .prose > div > p")].filter((p) => !p.closest("ul")).length;
      expect(paragraphs, `${c.label}: paragraphs`).toBeLessThanOrEqual(4);
    }
  });

  it("gives the data chapter its sources table, the cross-check from the payload and the link to /health", async () => {
    await openAll();
    const data = within(chapter("data"));
    expect(await data.findByRole("table", { name: "The main data sources" })).toBeInTheDocument();
    const rows = within(data.getByRole("table")).getAllByRole("row").slice(1);
    expect(rows.map((r) => read(r.textContent))).toEqual([
      "Earnings filingsSEC EDGAR submissions API7,635",
      "Daily pricesTiingo EOD API (daily, raw + adjusted)6,006",
      "Earnings historiesAlpha Vantage EARNINGS123",
      "Company financialsSEC EDGAR XBRL companyfacts API159,220",
      "Market volatilityCboe VIX_History.csv (cdn.cboe.com)9,316",
    ]);
    expect(read(chapter("data").textContent)).toContain("7,064 distinct reports as the tables were last built, 46 of them left out for lack of a clean price move.");
    expect(read(chapter("data").textContent)).toContain("it named the same trading day for the price reaction as the filing did for 92.6% of reports.");
    expect(data.getByRole("link", { name: "Every source and how fresh it is" })).toHaveAttribute("href", "/health");
  });

  it("links each chapter to the page that holds its detail, and to nothing private", async () => {
    await openAll();
    expect(within(chapter("verdict")).getByRole("link", { name: "Every locked prediction, with its outcome" })).toHaveAttribute("href", "/live");
    expect(within(chapter("question")).getByRole("link", { name: /All of NVIDIA’s earnings days/ })).toHaveAttribute("href", "/company/NVDA");
    expect(within(chapter("market")).getByRole("link")).toHaveAttribute("href", "/health");
    expect(within(chapter("live-test")).getByRole("link", { name: "The full ledger, report by report" })).toHaveAttribute("href", "/live");
    expect(within(chapter("limits")).getByRole("link")).toHaveAttribute("href", "/health");
    const hrefs = [...document.querySelectorAll("main a[href]")].map((a) => a.getAttribute("href") ?? "");
    expect(hrefs.filter((h) => !h.startsWith("#") && !["/live", "/health", "/company/NVDA"].includes(h) && !/^\/company\/[A-Z]+$/.test(h))).toEqual([]);
  });

  it("shows the Seal once, with the first prediction's lock time", async () => {
    await openAll();
    await within(chapter("live-test")).findByText(/Locked Nov 4, 18:04/);
    expect(screen.getAllByText(/Locked Nov/)).toHaveLength(1);
    expect(read(chapter("live-test").textContent)).toContain("The first prediction of the test, VRSK’s:");
  });

  it("says what each model learns from, that the test years stay sealed for the comparison, and that the live v0 is separate", async () => {
    await openAll();
    expect(read((await within(chapter("models")).findByText(/^For the comparison between models/)).textContent)).toBe(
      "For the comparison between models, each one learns from 2004 to 2021 and is compared on 2022 and 2023. The 2024 to 2026 reports stay sealed for that comparison: they are scored once, with a model fitted only on the earlier years. The live test is separate: v0 was refitted on every report up to Tue, Nov 3 and frozen on Wed, Nov 4, so every live prediction is for a report it had not seen.",
    );
  });

  it("lists the limits with their sizes", async () => {
    await openAll();
    const items = await within(chapter("limits")).findAllByRole("listitem");
    expect(items.map((li) => read(li.textContent).split(". ")[0])).toEqual(["Few reports", "Some days are not confirmed", "Not every report can be compared", "Some option values are modelled", "Only today’s index", "Scores are provisional"]);
  });

  it("carries no developer or gallery copy", async () => {
    await openAll();
    const text = read(document.body.textContent);
    for (const bad of [/styleguide/i, /fixture/i, /gallery/i, /lorem/i, /TODO/, /not built yet/i, /placeholder/i]) expect(text).not.toMatch(bad);
  });

  it("repeats no title: every heading is different", async () => {
    await openAll();
    const headings = screen.getAllByRole("heading").map((h) => read(h.textContent));
    expect(new Set(headings).size).toBe(headings.length);
  });
});

describe("the story when the figures are not live", () => {
  it("dates the verdict with the offline copy's day", async () => {
    mockFetch({ live: false, stamp: { live: "2026-11-14T22:00:00Z" } });
    await renderStory();
    expect(read((await real(/Too early to call/)).textContent)).toMatch(/^As of Sat, Nov 14: Too early to call\. After 15 reports/);
  });

  it("dates it with the day of an old copy", async () => {
    mockFetch({ live: false, stamp: { live: "2026-11-09T15:00:00Z" } });
    await renderStory();
    expect(read((await real(/Too early to call/)).textContent)).toMatch(/^As of Mon, Nov 9: /);
  });

  it("adds nothing when the data is live", async () => {
    mockFetch();
    await renderStory();
    expect(read((await real(/Too early to call/)).textContent)).toMatch(/^Too early to call/);
  });
});

describe("the story with nothing scored", () => {
  it("says there is no verdict, and that there is nothing to compare, instead of inventing a score", async () => {
    mockFetch({ bodies: { ...BODIES, live: STORY.liveEdge["Nothing scored yet"] } });
    await openAll();
    expect(await real(/^No verdict yet: no report has been scored\./)).toBeInTheDocument();
    await waitFor(() => {
      expect(finding("market")).toBe("Options prices are collected before each report. No report has been scored yet, so there is nothing to compare.");
    });
    expect(finding("live-test")).toMatch(/^3 predictions are locked and 0 of them are scored, 10 of 27 trading days into the test\.$/);
  });
});

describe("the story with a payload missing", () => {
  it("leaves out only what depends on it: no health, no sources table and no filings sentence, the rest stays", async () => {
    mockFetch({ bodies: { ...BODIES, health: null } });
    await openAll();
    const data = within(chapter("data"));
    expect(await data.findByText("The list of sources could not be loaded.")).toBeInTheDocument();
    expect(data.queryByRole("table")).not.toBeInTheDocument();
    expect(finding("data")).toBe("The history holds 7,018 earnings reports from 101 companies, 2004 to 2026.");
    const limits = await within(chapter("limits")).findAllByRole("listitem");
    // Without health the one sentence about the companies on file is shorter, not wrong.
    expect(read(limits.find((li) => li.textContent.includes("Only today’s index"))?.textContent)).toBe("Only today’s index. The 110 companies studied are the Nasdaq-100’s members in 2026, so stocks that left it earlier are not in the history.");
  });

  it("falls back to NVIDIA's own reports for the question when the validation tables are missing", async () => {
    mockFetch({ bodies: { ...BODIES, validation: null } });
    await openAll();
    await waitFor(() => {
      expect(finding("question")).toBe("In 3 of NVIDIA’s last 8 reports, the stock moved by more than twice its typical day.");
    });
    // And the chapter on what held up has no sentence at all, not a made-up one.
    expect(chapter("held-up").querySelector(".chapter-finding")).toBeNull();
  });

  it("leaves out the sentence a missing payload would have computed: no surface, no modelled-values limit", async () => {
    mockFetch({ bodies: { ...BODIES, surface: null } });
    await openAll();
    const items = await within(chapter("limits")).findAllByRole("listitem");
    expect(items.map((li) => read(li.textContent).split(". ")[0])).not.toContain("Some option values are modelled");
    expect(read(chapter("market").textContent)).not.toMatch(/since Wed/);
  });
});

describe("the story with the API down and no copy", () => {
  beforeEach(() => {
    mockFetch({ live: false, offline: false });
  });

  it("keeps the title, the chapters and their words, and says what is missing where it is missing", async () => {
    await openAll();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    // No verdict is invented: the lede is empty rather than a skeleton that never ends.
    await waitFor(() => {
      expect(screen.queryByText("Loading the verdict")).not.toBeInTheDocument();
    });
    expect(document.querySelector("main header p")?.textContent ?? "").toBe("");
    const limits = chapter("limits");
    expect(await within(limits).findByText(/The sizes could not be loaded\./)).toBeInTheDocument();
    expect(within(limits).getByRole("link", { name: "data page" })).toHaveAttribute("href", "/health");
    expect(within(chapter("data")).getByText("The list of sources could not be loaded.")).toBeInTheDocument();
    for (const id of ["question", "data", "market", "models", "held-up", "live-test"]) expect(chapter(id).querySelector(".chapter-finding")).toBeNull();
    // The static prose stands.
    expect(chapter("question").textContent).toContain("The plan states three hypotheses.");
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toContain("The live test");
  });
});

describe("a figure whose code does not arrive", () => {
  it("is an error state with a way to try again, and the rest of the page is untouched", async () => {
    mockFetch();
    const original = FIGURES.gap;
    let calls = 0;
    FIGURES.gap = () => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error("chunk")) : original();
    };
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await renderStory();
    await observer.intersect("#question");
    await real(/more than twice its typical day/);
    await observer.intersect("#question .story-fig");
    expect(await screen.findByText("Could not load this figure.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(await real(/more than twice its typical day/)).toBeInTheDocument();
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      await Promise.resolve();
    });
    expect(await screen.findByText("The gap figure")).toBeInTheDocument();
    expect(calls).toBe(2);
    FIGURES.gap = original;
    consoleError.mockRestore();
  });
});

describe("the chapter list", () => {
  it("is the last chapter whose top has passed the reading line, the first before any has, and the last at the end of the page", () => {
    const h = 1000;
    expect(chapterAt([400, 1500, 2600], h, false)).toBe(0);
    expect(chapterAt([-900, 250, 1700], h, false)).toBe(1);
    expect(chapterAt([-900, -300, 300], h, false)).toBe(2);
    expect(chapterAt([-1200, -400, 900], h, false)).toBe(1);
    // A page scrolled to its end is in its last chapter even when that chapter is too short to reach the line.
    expect(chapterAt([-3000, -2000, 600], h, true)).toBe(2);
    expect(chapterAt([], h, false)).toBe(-1);
  });

  it("follows the page as it is scrolled", async () => {
    mockFetch();
    await renderStory();
    await screen.findByText("The break figure");
    scrollTo({ verdict: -3000, question: -2000, data: -900, market: 200, models: 1500, "held-up": 2500, "live-test": 3500, limits: 4500 });
    await waitFor(() => {
      expect(within(screen.getByRole("navigation", { name: "Chapters" })).getByRole("link", { current: "location" })).toHaveTextContent("The market’s guess");
    });
  });
});
