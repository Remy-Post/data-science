// What the data page says about the three collection jobs: what each does, when it should run, and whether each scheduled start
// was followed by a run. The schedule is the API's (the cron lines of the job's workflow file) and the evidence is the job's
// commits of the last ten days, so nothing here names a time.
//
// There was no lateness rule in the first version of the site (it showed only the age of each job's newest commit); this one judges
// every scheduled start separately, so a run that was skipped cannot hide behind a later one.

import type { ApiResult } from "../api/client";
import type { components } from "../api/schema";
import { formatDuration, formatMoment, NBSP, parseInstant } from "./format";
import { sectionOf, type Health } from "./healthView";

type Job = components["schemas"]["Job"];
type Snapshot = components["schemas"]["SnapshotRun"];

export type JobKey = "options-snapshot" | "daily-data" | "sec-collect";

export type JobSpec = {
  /** The key the API's `jobs` map uses. */
  key: JobKey;
  /** The job's name in a table. */
  name: string;
  /** The job named inside a sentence ("2 of 3 scheduled jobs are late: option snapshots and daily data"). */
  inSentence: string;
  /** What it does, in a few words. */
  does: string;
};

/** The three jobs, in table order. What each does is words for a reader; when it runs comes from the API. */
export const JOBS: readonly JobSpec[] = [
  { key: "options-snapshot", name: "Option snapshots", inSentence: "option snapshots", does: "Records every option chain and locks predictions for the next reports." },
  { key: "daily-data", name: "Daily data", inSentence: "daily data", does: "Adds new SEC filings, earnings histories, prices and market series." },
  { key: "sec-collect", name: "SEC collection", inSentence: "SEC collection", does: "Reads SEC filings on demand." },
];

/**
 * How long after a scheduled start (or after the next one) a run may still finish and count for it. GitHub starts scheduled runs
 * late, and a commit is made when a run ENDS: in the first two weeks of the live test runs committed 3.5 to 7 hours after their start
 * time. Nine hours is that longest wait with room, and still catches a missed day.
 */
export const GRACE_HOURS = 9;
/** How far back starts are judged. The API holds ten days of commits; judging stops a day short of that so every run that could count is in the window. */
export const JUDGE_DAYS = 9;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** One scheduled start-of-day time (UTC) and the weekdays it applies to (0 is Sunday). */
export type Slot = { hour: number; minute: number; days: readonly number[] };

const WEEKDAYS = [1, 2, 3, 4, 5] as const;
const NAMES = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"] as const;

/** Numbers of a cron field such as "37", "1-5" or "1,3,5", within `max`; null for anything else (a step, a name, a wildcard). */
function fieldNumbers(field: string, min: number, max: number): number[] | null {
  const out: number[] = [];
  for (const part of field.split(",")) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return null;
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    if (from < min || to > max || from > to) return null;
    for (let n = from; n <= to; n += 1) out.push(n);
  }
  return out;
}

/**
 * The start times in one GitHub cron line (UTC), or null when the line is outside what the data page understands (a step such as
 * "every 15 minutes", a day of the month, a month, a weekday name). A job whose schedule is not understood is "not known", never late. Understood:
 * `M H * * D` where M and H are numbers or lists and D is `*` or numbers/ranges/lists (0 to 7, both 0 and 7 being Sunday).
 */
export function parseCron(line: string): Slot[] | null {
  const fields = line.trim().split(/\s+/);
  if (fields.length !== 5 || fields[2] !== "*" || fields[3] !== "*") return null;
  const minutes = fieldNumbers(fields[0] ?? "", 0, 59);
  const hours = fieldNumbers(fields[1] ?? "", 0, 23);
  const weekdays = fields[4] === "*" ? [0, 1, 2, 3, 4, 5, 6] : fieldNumbers(fields[4] ?? "", 0, 7);
  if (!minutes || !hours || !weekdays) return null;
  const days = [...new Set(weekdays.map((d) => d % 7))].sort();
  return hours.flatMap((hour) => minutes.map((minute) => ({ hour, minute, days })));
}

/** Every start of the job's cron lines, or null when any line is not understood (or there is none). */
export function slotsOf(cron: readonly string[] | null | undefined): Slot[] | null {
  if (!cron || cron.length === 0) return null;
  const all: Slot[] = [];
  for (const line of cron) {
    const slots = parseCron(line);
    if (!slots) return null;
    all.push(...slots);
  }
  return all;
}

/** Every scheduled start (UTC) from `from` to `to`, oldest first. */
export function startsBetween(slots: readonly Slot[], from: Date, to: Date): Date[] {
  const out: Date[] = [];
  const first = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  for (let day = first.getTime(); day <= to.getTime(); day += DAY) {
    const d = new Date(day);
    for (const s of slots) {
      if (!s.days.includes(d.getUTCDay())) continue;
      const at = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), s.hour, s.minute));
      if (at.getTime() >= from.getTime() && at.getTime() <= to.getTime()) out.push(at);
    }
  }
  return out.sort((a, b) => a.getTime() - b.getTime());
}

export type RunTime = { at: Date };

/**
 * Which scheduled starts have a run. Each run counts for at most one start: the latest start before it (and within the allowance: a
 * run counts for a start up to the next scheduled start plus the allowance) that has no run yet. Runs are taken oldest first, so a 19:37
 * run that ends at 02:38 takes the 21:23 start, the 04:02 run that follows takes the 19:37 one, and a run that is missing leaves one start
 * without a run, whichever it was. A skipped run cannot hide behind a later one. Returns each start and the run that covers it (null: no run).
 */
export function matchStarts(starts: readonly Date[], runs: readonly Date[], nextAfterLast: Date): { start: Date; run: Date | null }[] {
  const rows: { start: Date; run: Date | null }[] = starts.map((start) => ({ start, run: null }));
  const limit = (i: number) => (starts[i + 1] ?? nextAfterLast).getTime() + GRACE_HOURS * HOUR;
  for (const run of [...runs].sort((a, b) => a.getTime() - b.getTime())) {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i];
      if (row?.run === null && (starts[i] ?? new Date(Number.NaN)).getTime() <= run.getTime() && run.getTime() <= limit(i)) {
        row.run = run;
        break;
      }
    }
  }
  return rows;
}

export type JobState = "on time" | "late" | "skipped" | "by hand" | "unknown";

export type JobStatus = {
  spec: JobSpec;
  state: JobState;
  /** The job's cron lines, as the API sends them. */
  cron: readonly string[];
  /** The newest commit of the job (when its last run ended), or null when it has none in the API's window. */
  lastRun: Date | null;
  /** How long before `now` that was, as words ("11 hours"), or null with no run. */
  age: string | null;
  /** The latest scheduled start that is already more than GRACE_HOURS old, the one the job is judged by at the least; null for a job run by hand or one whose schedule is not known. */
  due: Date | null;
  /** The starts of the judged days with no run to cover them, oldest first. */
  missed: Date[];
  /** How many starts were judged. */
  judged: number;
};

/** The real start of a snapshot run, when the data holds it: the run that ended at `commit` started within half an hour before it. */
function realStart(commit: Date, snapshots: readonly Pick<Snapshot, "started_utc">[]): Date {
  for (const s of snapshots) {
    const started = parseInstant(s.started_utc);
    if (started && commit.getTime() - started.getTime() >= 0 && commit.getTime() - started.getTime() <= 30 * 60_000) return started;
  }
  return commit;
}

/**
 * One job at `now`. A scheduled job's starts of the last JUDGE_DAYS days that are past their allowance are matched with its runs
 * (its commits of the last ten days, a run's own trigger deciding whether it counts: a run started by hand or by a push is not a
 * scheduled run). The job is "late" when its latest judged start has no run, "skipped" when an earlier one has none but the latest
 * does, and "on time" when every judged start has one. It is "unknown" when the API could not read the history or the workflow, or the
 * schedule is not one this page understands, and "by hand" when the workflow has no schedule. For the option snapshots, `snapshots`
 * gives each run's real start where the data holds it (a commit is made when a run ends, not when it starts).
 */
export function jobStatus(spec: JobSpec, job: Job | null | undefined, snapshots: readonly Pick<Snapshot, "started_utc">[], now: Date): JobStatus {
  const recent = job?.recent ?? [];
  const commits = recent.map((c) => parseInstant(c.committed)).filter((d): d is Date => d !== null);
  const lastRun = parseInstant(job?.committed) ?? commits.sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const base = { spec, cron: job?.cron ?? [], lastRun, age: lastRun ? formatDuration(now.getTime() - lastRun.getTime()) : null, due: null, missed: [] as Date[], judged: 0 };
  if (job?.scheduled === false) return { ...base, state: "by hand" };
  const slots = slotsOf(job?.cron);
  if (!job?.scheduled || !job.history_available || slots === null) return { ...base, state: "unknown" };

  // Scheduled runs only: a run started by hand or by a push (the trigger is known for the option snapshots) says nothing about a start.
  const runs = recent
    .filter((c) => c.trigger === null || c.trigger === "schedule")
    .flatMap((c) => {
      const at = parseInstant(c.committed);
      return at ? [spec.key === "options-snapshot" ? realStart(at, snapshots) : at] : [];
    });
  const from = new Date(now.getTime() - JUDGE_DAYS * DAY);
  const horizon = new Date(now.getTime() + 14 * DAY);
  const matched = matchStarts(startsBetween(slots, from, horizon), runs, new Date(horizon.getTime() + DAY));
  // Judged: the starts that are already more than GRACE_HOURS old. One of them with no run is missed.
  const judged = matched.filter((m) => m.start.getTime() + GRACE_HOURS * HOUR <= now.getTime());
  const latest = judged.at(-1);
  const missed = judged.filter((m) => m.run === null).map((m) => m.start);
  const state: JobState = missed.length === 0 ? "on time" : latest?.run === null ? "late" : "skipped";
  return { ...base, state, due: latest?.start ?? null, missed, judged: judged.length };
}

/** Every job's status at `now`, in table order. A job the payload leaves out is "unknown", never late. */
export function jobStatuses(jobs: Readonly<Record<string, Job | null | undefined>> | null | undefined, snapshots: readonly Pick<Snapshot, "started_utc">[], now: Date): JobStatus[] {
  return JOBS.map((spec) => jobStatus(spec, jobs?.[spec.key], snapshots, now));
}

/** The moment a health payload is judged at: when it was built, so an offline copy reads as it was then; the clock only when the payload has no time. */
export function judgedAt(generatedAt: string | null | undefined, clock: number): Date {
  return parseInstant(generatedAt) ?? new Date(clock);
}

/**
 * What the nav's Data link says about the jobs, or null when it says nothing: the words its name gains ("option snapshots late"), for
 * the scheduled jobs whose latest start has no run. Judged by `jobStatuses`, on the same payload and at the same moment as the data page,
 * so the two never disagree. Only "late" counts: a job that skipped a run and has run since is working now, and the data page reports
 * the skip for the nine days it is judged; marking it in the nav would be an alarm about the past. Nothing while the payload loads
 * (`health` undefined) or when it failed, and nothing for a job run by hand or one whose state is not known, or for anything else on the
 * page (a processed-data rebuild): a mark that is wrong once teaches the reader to ignore it.
 *
 * Total: the nav sits above every page's error boundary, and the client checks only a payload's top-level names, so a payload malformed
 * further down (a null commit, a list that is an object) is "nothing to say", never an error that takes the whole site down.
 */
export function jobsAlert(health: ApiResult<Health> | undefined, failed: boolean, clock: number): string | null {
  if (!health || failed) return null;
  try {
    const statuses = jobStatuses(sectionOf(health.data, "jobs"), sectionOf(health.data, "snapshots") ?? [], judgedAt(health.generatedAt, clock));
    const late = statuses.filter((s) => s.state === "late").map((s) => s.spec.inSentence);
    return late.length > 0 ? `${join(late)} late` : null;
  } catch {
    return null;
  }
}

function join(names: readonly string[]): string {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

/**
 * The jobs part of the data page's verdict. With no history to judge by: "Job history is not available." Otherwise, from the
 * scheduled jobs: "Both scheduled jobs ran each time they were due." (every start has a run), "1 of 2 scheduled jobs is late:
 * daily data." (the latest start has none), and "1 of 2 scheduled jobs skipped a run: option snapshots." (an earlier one has none).
 * A job run only by hand cannot be late, so it is not in the count.
 */
export function pipelineVerdict(statuses: readonly JobStatus[]): string {
  const scheduled = statuses.filter((s) => s.state !== "by hand");
  if (scheduled.length === 0 || scheduled.every((s) => s.state === "unknown")) return "Job history is not available.";
  const late = scheduled.filter((s) => s.state === "late");
  const skipped = scheduled.filter((s) => s.state === "skipped");
  const of = (n: number) => `${n} of ${scheduled.length} scheduled ${scheduled.length === 1 ? "job" : "jobs"}`;
  const parts: string[] = [];
  if (late.length > 0) parts.push(`${of(late.length)} ${late.length === 1 ? "is" : "are"} late: ${join(late.map((s) => s.spec.inSentence))}`);
  if (skipped.length > 0) parts.push(late.length > 0 ? `${join(skipped.map((s) => s.spec.inSentence))} also skipped an earlier run` : `${of(skipped.length)} ${skipped.length === 1 ? "skipped a run" : "skipped runs"}: ${join(skipped.map((s) => s.spec.inSentence))}`);
  if (parts.length > 0) return `${parts.join("; ")}.`;
  const known = scheduled.filter((s) => s.state === "on time");
  const unknown = scheduled.length - known.length;
  const who = scheduled.length === 1 ? "The scheduled job" : scheduled.length === 2 ? "Both scheduled jobs" : `All ${scheduled.length} scheduled jobs`;
  return unknown === 0 ? `${who} ran each time ${scheduled.length === 1 ? "it was" : "they were"} due.` : `${known.length} of ${scheduled.length} scheduled jobs ran each time they were due; the other is not known.`;
}

/** "Weekdays at 19:37 and 21:23 UTC", "Every day at 06:00 UTC", "Fridays at 12:00 UTC"; "Run by hand" for a job with no schedule; null when it is not understood. */
export function scheduleText(cron: readonly string[] | null | undefined, scheduled: boolean | null | undefined): string | null {
  if (scheduled === false) return "Run by hand";
  const slots = slotsOf(cron);
  if (!slots) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const groups = new Map<string, string[]>();
  for (const s of slots) {
    const days = s.days.length === 7 ? "Every day" : s.days.length === 5 && WEEKDAYS.every((d) => s.days.includes(d)) ? "Weekdays" : join(s.days.map((d) => NAMES[d] ?? ""));
    groups.set(days, [...(groups.get(days) ?? []), `${pad(s.hour)}:${pad(s.minute)}`]);
  }
  return [...groups].map(([days, times]) => `${days} at ${join([...new Set(times)].sort())}${NBSP}UTC`).join("; ");
}

/** The trigger of a run, in words (GitHub's own event names). */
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

/**
 * The sentence above the jobs table: which jobs run on a schedule, and when the judgement was made (the moment the data on the page
 * was built, so an offline copy reads as it was then).
 */
export function jobsLead(statuses: readonly JobStatus[], now: Date): string {
  const hand = statuses.filter((s) => s.state === "by hand").map((s) => s.spec.name);
  const scheduled = statuses.length - hand.length;
  const split = hand.length === 0 ? `All ${statuses.length} jobs run on a schedule.` : `${scheduled} of the ${statuses.length} jobs run on a schedule; ${join(hand)} ${hand.length === 1 ? "is" : "are"} run by hand.`;
  return `${split} Judged ${formatMoment(now)}, when the data on this page was built.`;
}

/** The lateness rule, in two short sentences, for the note under the jobs table. */
export const LATE_RULE = `Each scheduled start needs its own run, and a start counts as missed once the next one and ${GRACE_HOURS} hours have passed (GitHub often starts runs hours late). The time shown for a run is when it ended, not when it started.`;
