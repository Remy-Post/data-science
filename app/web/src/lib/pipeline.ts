// What the data page says about the three collection jobs: what each does, when it should run, and whether it is late.
//
// There was no lateness rule in the first version of the site (it showed only the age of each job's newest commit), so this
// is the rule, written from the workflows in .github/workflows. pipeline.test.ts reads those files and fails when the
// schedule below no longer matches them.

import { formatDuration, NBSP, parseInstant } from "./format";

/** One run time of a scheduled job, in UTC on Monday to Friday (a GitHub cron `M H * * 1-5`). */
export type Slot = { hour: number; minute: number };

export type JobSpec = {
  /** The key the API's `jobs` map uses. */
  key: "options-snapshot" | "daily-data" | "sec-collect";
  /** The job's name in a table. */
  name: string;
  /** The job named inside a sentence ("2 of 3 scheduled jobs are late: options snapshot and daily data"). */
  inSentence: string;
  /** What it does, in a few words. */
  does: string;
  /** The workflow file that defines it. */
  workflow: string;
  /** When it should start, or null for a job that is only run by hand. */
  slots: readonly Slot[] | null;
};

export const JOBS: readonly JobSpec[] = [
  {
    key: "options-snapshot",
    name: "Option snapshots",
    inSentence: "option snapshots",
    does: "Records every option chain and locks predictions for the next reports.",
    workflow: "options-snapshot.yml",
    slots: [
      { hour: 19, minute: 37 },
      { hour: 21, minute: 23 },
    ],
  },
  {
    key: "daily-data",
    name: "Daily data",
    inSentence: "daily data",
    does: "Adds new SEC filings, earnings histories, prices and market series.",
    workflow: "daily-data.yml",
    slots: [{ hour: 23, minute: 45 }],
  },
  {
    key: "sec-collect",
    name: "SEC collection",
    inSentence: "SEC collection",
    does: "Reads SEC filings on demand.",
    workflow: "sec-collect.yml",
    slots: null,
  },
];

/**
 * How long after its start a scheduled run may take to commit before it counts as late. GitHub starts scheduled runs
 * late, and the first two weeks of the live test show how late: a run committed 3.5 to 7 hours after its start time
 * (git log of the job commits, Nov 4 to Nov 17). Nine hours is that longest wait with room, and still catches a day's
 * missed run.
 */
export const GRACE_HOURS = 9;

const HOUR = 3_600_000;
/** How far back the search for the newest due run goes: over a weekend and a holiday there is no run for four days. */
const LOOKBACK_DAYS = 8;

/** The newest scheduled start (UTC, Monday to Friday) at or before `at`, or null for a job with no schedule. */
export function newestSlot(slots: readonly Slot[] | null, at: Date): Date | null {
  if (!slots) return null;
  for (let back = 0; back <= LOOKBACK_DAYS; back += 1) {
    const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() - back));
    const weekday = day.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const starts = slots
      .map((s) => new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), s.hour, s.minute)))
      .filter((d) => d.getTime() <= at.getTime())
      .sort((a, b) => b.getTime() - a.getTime());
    if (starts[0]) return starts[0];
  }
  return null;
}

export type JobState = "on time" | "late" | "by hand";

export type JobStatus = {
  spec: JobSpec;
  state: JobState;
  /** The newest commit of the job, or null when the API has none in its window (10 days). */
  lastRun: Date | null;
  /** How long before `now` it was, as words ("11 hours"), or null with no run. */
  age: string | null;
};

/**
 * The rule. A scheduled job is late when it has not committed since its newest scheduled start that is already more
 * than GRACE_HOURS old. So a run due at 23:45 UTC counts as late from 08:45 the next morning, unless the job has committed
 * since 23:45. A job with no commit in the API's ten-day window is late. A job that is only run by hand is never late.
 * `committed` is the newest commit's time (an ISO timestamp), `now` the moment the judgement is made.
 */
export function jobStatus(spec: JobSpec, committed: string | null | undefined, now: Date): JobStatus {
  const lastRun = parseInstant(committed);
  const age = lastRun ? formatDuration(now.getTime() - lastRun.getTime()) : null;
  if (!spec.slots) return { spec, state: "by hand", lastRun, age };
  const due = newestSlot(spec.slots, new Date(now.getTime() - GRACE_HOURS * HOUR));
  const late = due !== null && (lastRun === null || lastRun.getTime() < due.getTime());
  return { spec, state: late ? "late" : "on time", lastRun, age };
}

/** Every job's status at `now`, in table order. */
export function jobStatuses(jobs: Readonly<Record<string, { committed?: string | null | undefined } | null | undefined>>, now: Date): JobStatus[] {
  return JOBS.map((spec) => jobStatus(spec, jobs[spec.key]?.committed, now));
}

function join(names: readonly string[]): string {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

/**
 * The verdict under the page title: "Collection is on schedule." or "1 of 2 scheduled jobs is late: daily data." The count
 * is of the jobs that have a schedule: a job run only by hand cannot be late, so it is not in it.
 */
export function pipelineVerdict(statuses: readonly JobStatus[]): string {
  const scheduled = statuses.filter((s) => s.state !== "by hand");
  const late = scheduled.filter((s) => s.state === "late");
  if (late.length === 0) return "Collection is on schedule.";
  return `${late.length} of ${scheduled.length} scheduled jobs ${late.length === 1 ? "is" : "are"} late: ${join(late.map((s) => s.spec.inSentence))}.`;
}

/** "Weekdays at 19:37 and 21:23 UTC" for a schedule, "Run by hand" for none. */
export function scheduleText(slots: readonly Slot[] | null): string {
  if (!slots) return "Run by hand";
  const pad = (n: number) => String(n).padStart(2, "0");
  const times = slots.map((s) => `${pad(s.hour)}:${pad(s.minute)}`);
  return `Weekdays at ${join(times)}${NBSP}UTC`;
}

/** The trigger of an option snapshot run, in words (GitHub's own event names). */
export function triggerText(trigger: string): string {
  switch (trigger) {
    case "schedule":
      return "scheduled";
    case "workflow_dispatch":
      return "by hand";
    case "push":
      return "after a code change";
    default:
      return trigger.replaceAll("_", " ");
  }
}
