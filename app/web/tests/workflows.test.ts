// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { JOBS } from "../src/lib/pipeline";

// The data page judges each collection job against its schedule (src/lib/pipeline.ts). The schedule is written there once;
// this fails when it stops matching the workflows in .github/workflows.
const here = dirname(fileURLToPath(import.meta.url));
const workflow = (file: string) => readFileSync(resolve(here, "../../../.github/workflows", file), "utf8");
const crons = (file: string) => [...workflow(file).matchAll(/-\s*cron:\s*"(\d+) (\d+) \* \* 1-5"/g)].map((m) => ({ hour: Number(m[2]), minute: Number(m[1]) }));

describe("the jobs' schedules match their workflows", () => {
  it.each(JOBS.filter((j) => j.slots !== null))("$key runs at the workflow's cron times, Monday to Friday", (job) => {
    expect(crons(job.workflow)).toEqual(job.slots);
  });

  it.each(JOBS.filter((j) => j.slots === null))("$key has no cron in its workflow: it only runs by hand", (job) => {
    const text = workflow(job.workflow);
    expect(text).not.toMatch(/^\s*schedule:/m);
    expect(text).toMatch(/workflow_dispatch:/);
  });

  it("every cron in the three workflows is a Monday-to-Friday one the table knows", () => {
    const all = JOBS.flatMap((j) => (workflow(j.workflow).match(/cron:/g) ?? []).map(() => j.key));
    expect(all.length).toBe(JOBS.reduce((n, j) => n + (j.slots?.length ?? 0), 0));
  });
});
