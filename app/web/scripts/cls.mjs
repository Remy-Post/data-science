// Layout shift of every route, repeated: the budget is 0.02 at every width, every run.
//
//   API_TARGET=http://127.0.0.1:8798 npm run build && API_TARGET=http://127.0.0.1:8798 npm run cls
//   npm run cls -- /runs --widths 320,360,390 --runs 5     only this route, these widths, five runs each
//
// Serves dist/ with `vite preview` (production CSP; /api is proxied to API_TARGET), loads each route at each width in both colour schemes, `--runs`
// times (default 5), and sums the layout shifts without recent input until the page has settled. The story is scrolled through at a reader's pace,
// as `npm run shots` does, so its figures arrive while the page moves. It fails (exit 1) when any single run is over the budget, and prints the
// largest source of the worst run, so the cause is in the output. Pages load four at a time: shifts depend on the order things arrive, and a
// run that is unlucky is the run that matters.
import { chromium } from "@playwright/test";
import { existsSync } from "node:fs";
import { preview } from "vite";

if (!existsSync("dist/index.html")) {
  console.error("cls: dist/ is missing; run `npm run build` first.");
  process.exit(2);
}
const args = process.argv.slice(2);
const flag = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const skip = new Set(["--widths", "--runs", "--schemes"].flatMap((f) => (args.includes(f) ? [args.indexOf(f), args.indexOf(f) + 1] : [])));
const picked = args.filter((a, i) => a.startsWith("/") && !skip.has(i));
const ROUTES = picked.length > 0 ? picked : ["/", "/live", "/health", "/runs", "/company/CSCO", "/company/ARM", "/company/PANW", "/company/NOPE", "/nope"];
const WIDTHS = flag("--widths", "320,360,390,768,1024,1440,1920").split(",").map(Number);
const SCHEMES = flag("--schemes", "light,dark").split(",");
const RUNS = Number(flag("--runs", "5"));
const BUDGET = 0.02;
const PORT = Number(process.env.CLS_PORT ?? 4197);

const server = await preview({ root: process.cwd(), logLevel: "error", preview: { port: PORT, strictPort: true, open: false } });
const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });

async function once(route, width, scheme) {
  const context = await browser.newContext({ viewport: { width, height: width < 768 ? 844 : 900 }, colorScheme: scheme, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__cls = 0;
    window.__shifts = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.hadRecentInput) continue;
        window.__cls += e.value;
        window.__shifts.push({ value: e.value, at: Math.round(e.startTime), sources: e.sources.map((s) => `${s.node?.nodeName ?? "?"}.${String(s.node?.className ?? "").slice(0, 30)} ${(s.node?.textContent ?? "").slice(0, 24)} ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)}`) });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.goto(`http://localhost:${PORT}${route}`, { waitUntil: "load" });
  await page.waitForFunction(() => /Data to |Checked |Offline copy|Last live data|No data source can be reached/.test(document.querySelector("footer")?.textContent ?? ""), null, { timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  if (route === "/") {
    for (let round = 0; round < 8; round += 1) {
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      for (let y = 0; y < height; y += 400) {
        await page.evaluate((top) => window.scrollTo(0, top), y);
        await page.waitForTimeout(120);
      }
      await page.waitForTimeout(700);
      if ((await page.evaluate(() => document.querySelectorAll('[aria-busy="true"], .chapter-finding [role=status]').length)) === 0) break;
    }
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  await page.waitForTimeout(1200);
  const result = await page.evaluate(() => ({ cls: window.__cls, shifts: window.__shifts }));
  await context.close();
  return result;
}

const jobs = [];
for (const route of ROUTES) for (const width of WIDTHS) for (const scheme of SCHEMES) jobs.push({ route, width, scheme });
const results = new Map();
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++];
    const runs = [];
    for (let i = 0; i < RUNS; i += 1) runs.push(await once(job.route, job.width, job.scheme));
    results.set(`${job.route} ${job.width}px ${job.scheme}`, runs);
  }
}
try {
  await Promise.all([worker(), worker(), worker(), worker()]);
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}

const failures = [];
let worst = 0;
for (const job of jobs) {
  const key = `${job.route} ${job.width}px ${job.scheme}`;
  const runs = results.get(key) ?? [];
  const values = runs.map((r) => r.cls);
  const max = Math.max(...values);
  worst = Math.max(worst, max);
  console.log(`${max > BUDGET ? "FAIL" : "ok  "} ${key}  ${values.map((v) => v.toFixed(4)).join(" ")}`);
  if (max > BUDGET) {
    const run = runs[values.indexOf(max)];
    failures.push(`${key}: ${max.toFixed(4)} > ${BUDGET}; ${run.shifts.map((s) => `${s.value.toFixed(4)} at ${s.at}ms ${s.sources.join("; ")}`).join(" | ")}`);
  }
}
if (failures.length > 0) {
  console.error(`\ncls: ${failures.length} combination(s) over ${BUDGET}:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`\ncls: ${jobs.length} combinations x ${RUNS} runs, the largest layout shift is ${worst.toFixed(4)} (budget ${BUDGET}).`);
