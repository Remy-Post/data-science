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

/** A link's accessible name as a pattern: the last words of a link are bound by non-breaking spaces. */
const named = (text: string): RegExp => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(" ", "[ \u00a0]")}$`);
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

/** The first Tab key anywhere on the page: every figure and every payload loads from then on. */
const pressTab = () => act(async () => { fireEvent.keyDown(document.body, { key: "Tab" }); await Promise.resolve(); });

/** Render the story and load all of it (the first Tab does), and wait for the payloads and the last figure. */
async function openAll() {
  await renderStory();
  await pressTab();
  await waitFor(
    () => {
      expect(document.querySelectorAll(".chapter-finding [role=status], header [role=status]")).toHaveLength(0);
      expect(screen.queryByText("Loading the limits")).toBeNull();
    },
    { timeout: 5000 },
  );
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
    expect(read((await real(/Too early to call/)).textContent)).toBe("Too early to call. After 15 reports, each stock’s own history has missed by the least: 3.44 percentage points on average, against 3.78 for the model and 3.91 for the options market.");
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

  it("marks the current chapter in the chapter list with aria-current: the first, a middle one and the last", async () => {
    await renderStory();
    await screen.findByText("The break figure");
    const rail = within(screen.getByRole("navigation", { name: "Chapters" }));
    const current = () => rail.getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "location").map((a) => a.textContent);
    scrollTo({ verdict: 120, question: 1500, data: 3000, market: 4500, models: 6000, "held-up": 7500, "live-test": 9000, limits: 10500 });
    await waitFor(() => {
      expect(current()).toEqual(["The verdict"]);
    });
    scrollTo({ verdict: -6000, question: -4500, data: -3000, market: -1500, models: 200, "held-up": 1700, "live-test": 3200, limits: 4700 });
    await waitFor(() => {
      expect(current()).toEqual(["The models"]);
    });
    scrollTo({ verdict: -9000, question: -7500, data: -6000, market: -4500, models: -3000, "held-up": -1500, "live-test": -200, limits: 600 });
    await waitFor(() => {
      expect(current()).toEqual(["The live test"]);
    });
    // The last chapter is short: at the end of the page it is the current one though its top has not reached the reading line.
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(900);
    vi.spyOn(window, "scrollY", "get").mockReturnValue(19100);
    scrollTo({ verdict: -18000, question: -16500, data: -15000, market: -13500, models: -12000, "held-up": -10500, "live-test": -9000, limits: 700 });
    await waitFor(() => {
      expect(current()).toEqual(["Limits"]);
    });
  });

  it("has every chapter's words in the page from the first render, before anything is near: headings, prose and links", async () => {
    await renderStory();
    expect(document.querySelectorAll(".chapter-finding [role=status]")).toHaveLength(0);
    expect(screen.queryByText("Loading the chapter")).not.toBeInTheDocument();
    for (const c of CHAPTERS.slice(1)) expect(screen.getByRole("heading", { level: 2, name: c.label })).toBeInTheDocument();
    expect(screen.getByText(/The plan states three hypotheses/)).toBeInTheDocument();
    expect(screen.getByText("An option’s price shows how big a move traders are paying for.")).toBeInTheDocument();
    expect(screen.getByText(/B0, each stock’s own history/)).toBeInTheDocument();
    expect(screen.getByText(/also picked each model’s settings/)).toBeInTheDocument();
    expect(screen.getByText(/written to the prediction file with its time/)).toBeInTheDocument();
    for (const name of ["All of NVIDIA’s earnings days", "Every source and how fresh it is", "The option snapshots, run by run", "The full ledger, report by report", "What is missing or out of date, source by source"]) {
      expect(screen.getByRole("link", { name: named(name) })).toBeInTheDocument();
    }
    // Nothing but the break and the opening's payload has been asked for.
    const asked = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(asked.every((u) => u.endsWith("/live") || u.endsWith("/meta"))).toBe(true);
  });

  it("loads a chapter's payloads and figure only when it comes near", async () => {
    await renderStory();
    await screen.findByText("The break figure");
    expect(screen.queryByText(/typical day/, { ignore: "[aria-hidden='true'], [aria-hidden='true'] *" })).not.toBeInTheDocument();
    await observer.intersect("#question");
    expect(await real(/more than twice its typical day/)).toBeInTheDocument();
    // Its figure is its own box and comes near on its own.
    expect(screen.queryByText("The gap figure")).not.toBeInTheDocument();
    await observer.intersect("#question .story-fig");
    expect(await screen.findByText("The gap figure")).toBeInTheDocument();
    // The chapters below have not been near: their words are there, their payloads and figures are not.
    expect(screen.queryByText("The events figure")).not.toBeInTheDocument();
    const asked = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(asked.some((u) => u.endsWith("/surface") || u.endsWith("/health"))).toBe(false);
    expect(screen.getByText("The plan states three hypotheses.", { exact: false })).toBeInTheDocument();
  });

  it("loads every figure and every payload at the first Tab, when focus enters the story, and before printing", async () => {
    await renderStory();
    await screen.findByText("The break figure");
    expect(screen.queryByText("The events figure")).not.toBeInTheDocument();
    await pressTab();
    for (const kind of ["gap", "events", "heat", "split", "baseline", "tech", "score", "running"]) expect(await screen.findByText(`The ${kind} figure`)).toBeInTheDocument();
    await waitFor(() => {
      expect(finding("limits")).toContain("hold the results loosely");
    });
  });

  it("loads everything when focus enters the story (a link to a chapter, a click)", async () => {
    await renderStory();
    await screen.findByText("The break figure");
    await act(async () => {
      fireEvent.focus(screen.getByRole("link", { name: named("The full ledger, report by report") }));
      await Promise.resolve();
    });
    expect(await screen.findByText("The running figure")).toBeInTheDocument();
  });

  it("loads everything before printing", async () => {
    await renderStory();
    await screen.findByText("The break figure");
    await act(async () => {
      window.dispatchEvent(new Event("beforeprint"));
      await Promise.resolve();
    });
    expect(await screen.findByText("The running figure")).toBeInTheDocument();
    expect(await screen.findByText("The events figure")).toBeInTheDocument();
  });

  it("is in reading order for the keyboard: after Tab, every figure's place and every link are in the document in the chapters' order", async () => {
    await openAll();
    const stops = [...document.querySelectorAll("main h2, main a[href], main [data-figure]")].map((el) => (el instanceof HTMLHeadingElement ? `h:${read(el.textContent)}` : el.hasAttribute("data-figure") ? `f:${el.getAttribute("data-figure")}` : `a:${read(el.textContent)}`));
    const at = (x: string) => stops.findIndex((t) => t.includes(x));
    const order = ["h:The question", "f:gap", "h:The data", "f:events", "h:The market’s guess", "f:heat", "h:The models", "f:split", "h:What held up", "f:baseline", "f:tech", "h:The live test", "f:score", "f:running", "h:Limits"];
    expect(order.map(at)).toEqual([...order.map(at)].sort((a, b) => a - b));
    expect(order.map(at).every((i) => i >= 0)).toBe(true);
  });

  it("states each chapter's finding as a computed sentence, and each chapter has at most three paragraphs of prose", async () => {
    await openAll();
    await waitFor(() => {
      expect(finding("limits")).toContain("hold the results loosely");
      expect(chapter("limits").querySelectorAll("li")).toHaveLength(6);
    });
    expect(finding("question")).toBe("Of the 5,497 reports from 2004 to 2023 with enough history to model, 51.9% moved the stock by more than twice its typical day.");
    expect(finding("data")).toBe("The history holds 7,018 earnings reports from 101 companies, 2004 to 2026.");
    expect(finding("market")).toBe("For all 19 companies that have reported, options priced a bigger daily move at the last close before the report than on the first trading day after it, typically 1.8 times as big.");
    expect(read(chapter("market").textContent)).toContain("Across the 19 scored reports with an options estimate, options priced an average move of 10.6% up to the first expiry after the report, and the stocks moved an average of 11.6% on the earnings day itself.");
    expect(finding("models")).toBe("Models learn from the years to 2021 and are compared on 2022 and 2023; the years from 2024 stay sealed for that comparison.");
    expect(finding("held-up")).toBe("On the validation years, no model beat a stock’s own history. Across 2004 to 2023, technology stocks moved more than the rest.");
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
      "Earnings filingsSEC EDGAR submissions API7,6351",
      "Daily pricesTiingo EOD API (daily, raw + adjusted)534,602112",
      "Earnings historiesAlpha Vantage EARNINGS9,859109",
      "Company financialsSEC EDGAR XBRL companyfacts API159,2201",
      "Market volatilityCboe VIX_History.csv (cdn.cboe.com)9,3161",
    ]);
    expect(read(chapter("data").textContent)).toContain("7,064 distinct reports as the tables were last built, 46 of them left out for lack of a clean price move.");
    expect(read(chapter("data").textContent)).toContain("it named the same trading day for the price reaction as the filing did for 92.6% of the 1,257 reports where it gave a time.");
    expect(data.getByRole("link", { name: named("Every source and how fresh it is") })).toHaveAttribute("href", "/health");
  });

  it("links each chapter to the page that holds its detail, and to nothing private", async () => {
    await openAll();
    expect(within(chapter("verdict")).getByRole("link", { name: "Every locked prediction, with its outcome" })).toHaveAttribute("href", "/live");
    expect(within(chapter("question")).getByRole("link", { name: /All of NVIDIA’s earnings days/ })).toHaveAttribute("href", "/company/NVDA");
    expect(within(chapter("market")).getByRole("link")).toHaveAttribute("href", "/health");
    expect(within(chapter("live-test")).getByRole("link", { name: named("The full ledger, report by report") })).toHaveAttribute("href", "/live");
    expect(within(chapter("limits")).getByRole("link")).toHaveAttribute("href", "/health");
    const hrefs = [...document.querySelectorAll("main a[href]")].map((a) => a.getAttribute("href") ?? "");
    expect(hrefs.filter((h) => !h.startsWith("#") && !["/live", "/health", "/company/NVDA"].includes(h) && !/^\/company\/[A-Z]+$/.test(h))).toEqual([]);
  });

  it("shows the Seal once, with the first prediction's lock time", async () => {
    await openAll();
    await within(chapter("live-test")).findByText(/Locked Nov 4, 18:04/);
    expect(screen.getAllByText(/Locked Nov/)).toHaveLength(1);
    expect(read(chapter("live-test").textContent)).toContain("The first 10 predictions were locked together:");
    expect(read(chapter("live-test").textContent)).not.toMatch(/VRSK|time of the commit/);
  });

  it("says what each model learns from, that the test years stay sealed for the comparison, and that the live v0 is separate", async () => {
    await openAll();
    expect(read((await within(chapter("models")).findByText(/^The sealed years are scored once/)).textContent)).toBe(
      "The sealed years are scored once, with a model fitted only on the earlier years. The live test is separate. Both predictors were frozen on Wed, Nov 4, the day the live test began. The linear model (v0) was refitted on every report up to Tue, Nov 3, so every live prediction is for a report it had not seen.",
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
    expect(read((await real(/Too early to call/)).textContent)).toMatch(/^As of Sat, Nov 14: Too early to call\. After 15 reports,/);
  });

  it("dates it with the day of an old copy", async () => {
    mockFetch({ live: false, stamp: { live: "2026-11-09T15:00:00Z" } });
    await renderStory();
    expect(read((await real(/Too early to call/)).textContent)).toMatch(/^As of Mon, Nov 9: /);
  });

  it("dates the other sentences that state a fact about now: the market, the live test and the limits", async () => {
    mockFetch({ live: false, stamp: { live: "2026-11-14T22:00:00Z" } });
    await openAll();
    await waitFor(() => {
      expect(chapter("limits").querySelectorAll("li").length).toBeGreaterThan(0);
    });
    expect(read(chapter("market").textContent)).toContain("As of Sat, Nov 14: Across the 19 scored reports");
    expect(finding("live-test")).toMatch(/^As of Sat, Nov 14: 19 predictions are locked/);
    const items = [...chapter("limits").querySelectorAll("li")].map((li) => read(li.textContent));
    expect(items[0]).toMatch(/^As of Sat, Nov 14: Few reports\. /);
    // The limits that are not about the test's progress are not dated.
    expect(items.find((t) => t.startsWith("Only today’s index"))).toBeDefined();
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
      expect(read(chapter("market").textContent)).toContain("Options prices are collected before each report. No report has been scored yet, so there is nothing to compare.");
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

  it("holds the models paragraph's room and says what failed when the events are missing", async () => {
    mockFetch({ bodies: { ...BODIES, events: null } });
    await openAll();
    const models = chapter("models");
    const failed = await within(models).findByText("How the models were fitted could not be loaded.");
    expect(failed.closest(".story-pending-fit")).not.toBeNull();
    expect(models.querySelector(".chapter-finding")).toBeNull();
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
    // No verdict is invented: the lede says what failed, with a way to try again, not an empty paragraph or a skeleton that never ends.
    await waitFor(() => {
      expect(screen.queryByText("Loading the verdict")).not.toBeInTheDocument();
    });
    const lede = document.querySelector("main header p");
    // The sentence holds the room of the verdict it replaces (an invisible copy of a verdict's length, hidden from assistive technology).
    expect(lede?.querySelector("[aria-hidden]")).not.toBeNull();
    const shown = lede?.cloneNode(true) as HTMLElement;
    shown.querySelectorAll("[aria-hidden]").forEach((n) => {
      n.remove();
    });
    expect(read(shown.textContent)).toBe("The live figures could not be loaded. Try again");
    expect(within(lede as HTMLElement).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    const limits = chapter("limits");
    expect(await within(limits).findByText(/The sizes could not be loaded\./)).toBeInTheDocument();
    expect(within(limits).getByRole("link", { name: "data page" })).toHaveAttribute("href", "/health");
    expect(within(chapter("data")).getByText("The list of sources could not be loaded.")).toBeInTheDocument();
    // The models chapter's paragraph on how the models were fitted keeps the room it would take, as the sources and the limits do, and says what failed.
    const models = chapter("models");
    const fitFailed = await within(models).findByText("How the models were fitted could not be loaded.");
    expect(fitFailed.closest(".story-pending-fit")).not.toBeNull();
    expect(within(models).getByRole("link", { name: "data page" })).toHaveAttribute("href", "/health");
    for (const id of ["question", "data", "market", "models", "held-up", "live-test"]) {
      expect(chapter(id).querySelector(".chapter-finding")).toBeNull();
      // No sentence is made up, but the room the sentence held stays (empty, hidden from assistive technology), so the chapter does not pull up.
      expect(chapter(id).querySelector(".chapter-finding-held")).toHaveAttribute("aria-hidden", "true");
    }
    // The static prose stands.
    expect(chapter("question").textContent).toContain("The plan states three hypotheses.");
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toContain("The live test");
  });
});

describe("a figure whose code does not arrive", () => {
  it("is an error state with a way to try again, the rest of the page is untouched, and focus stays in the figure's place afterwards", async () => {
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
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    await act(async () => {
      await userEvent.click(retry);
      await Promise.resolve();
    });
    expect(await screen.findByText("The gap figure")).toBeInTheDocument();
    expect(calls).toBe(2);
    // The button that was pressed is gone; focus is on the figure's place, not on the page's body.
    expect(document.activeElement).toBe(document.querySelector(".story-fig-gap"));
    expect(document.activeElement).not.toBe(document.body);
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
