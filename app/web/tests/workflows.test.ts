// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseCron } from "../src/lib/pipeline";

// The data page reads each job's schedule from the API, which reads it from the cron lines of .github/workflows. The page understands
// `M H * * D` lines; a line it cannot read makes that job's state "not known". This fails when a workflow gains a cron line the page
// would not understand, so the day it happens is not the day the page goes quiet.
const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(here, "../../../.github/workflows");
const crons = readdirSync(dir)
  .filter((f) => /\.ya?ml$/.test(f))
  .flatMap((f) => [...readFileSync(resolve(dir, f), "utf8").matchAll(/^\s*-?\s*cron:\s*["']?([^"'#\n]+?)["']?\s*(?:#.*)?$/gm)].map((m) => ({ file: f, line: (m[1] ?? "").trim() })));

describe("the cron lines of the workflows are ones the data page understands", () => {
  it("finds the schedules of the two scheduled jobs", () => {
    expect(crons.map((c) => c.file).sort()).toEqual(["daily-data.yml", "options-snapshot.yml", "options-snapshot.yml"]);
  });
  it.each(crons)("$file: $line", ({ line }) => {
    const slots = parseCron(line);
    expect(slots).not.toBeNull();
    expect(slots?.length).toBeGreaterThan(0);
  });
});
