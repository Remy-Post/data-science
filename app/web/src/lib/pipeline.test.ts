import { describe, expect, it } from "vitest";
import healthJson from "../routes/__fixtures__/health.json";
import { GRACE_HOURS, JOBS, JUDGE_DAYS, LATE_RULE, jobsAlert, jobStatus, jobStatuses, jobsLead, matchStarts, parseCron, pipelineVerdict, scheduleText, slotsOf, startsBetween, triggerText, type JobStatus } from "./pipeline";
import type { components } from "../api/schema";

type Job = components["schemas"]["Job"];
const at = (iso: string) => new Date(iso);
const NB = " ";
const spec = (key: string) => JOBS.find((j) => j.key === key)!;
const OPTIONS_CRON = ["37 19 * * 1-5", "23 21 * * 1-5"];
const DAILY_CRON = ["45 23 * * 1-5"];

/** A job as the API sends it: `recent` is the commits' times (newest first), each with the trigger given. */
const job = (times: string[], over: Partial<Job> = {}, trigger: "schedule" | "push" | "workflow_dispatch" | null = "schedule"): Job => ({
  sha: times[0] ? "abc1234" : null,
  committed: times[0] ?? null,
  subject: times[0] ? "a commit" : null,
  recent: times.map((committed, i) => ({ sha: `s${i}`, committed, trigger })),
  scheduled: true,
  cron: OPTIONS_CRON,
  history_available: true,
  ...over,
});

describe("parseCron", () => {
  it("reads a time on Monday to Friday", () => {
    expect(parseCron("37 19 * * 1-5")).toEqual([{ hour: 19, minute: 37, days: [1, 2, 3, 4, 5] }]);
  });
  it("reads lists of minutes and hours, and every day", () => {
    expect(parseCron("0,30 6,18 * * *")).toEqual([6, 18].flatMap((hour) => [0, 30].map((minute) => ({ hour, minute, days: [0, 1, 2, 3, 4, 5, 6] }))));
  });
  it("reads Sunday as 0 or 7, and a list of days", () => {
    expect(parseCron("0 12 * * 0,6,7")?.[0]?.days).toEqual([0, 6]);
    expect(parseCron("0 12 * * 2")?.[0]?.days).toEqual([2]);
  });
  it.each(["*/15 * * * *", "0 0 1 * *", "0 0 * 1 *", "0 0 * * MON", "0 24 * * *", "60 1 * * *", "0 0 * *", "0 0 * * 9", "5-1 0 * * *"])("does not understand %s: null, never a guess", (line) => {
    expect(parseCron(line)).toBeNull();
  });
});

describe("slotsOf", () => {
  it("joins every line, and is null when any line is not understood or there is none", () => {
    expect(slotsOf(OPTIONS_CRON)).toHaveLength(2);
    expect(slotsOf([...OPTIONS_CRON, "*/5 * * * *"])).toBeNull();
    expect(slotsOf([])).toBeNull();
    expect(slotsOf(null)).toBeNull();
  });
});

describe("startsBetween", () => {
  const slots = slotsOf(OPTIONS_CRON)!;
  it("lists the starts on weekdays only, oldest first, and keeps the ends", () => {
    const starts = startsBetween(slots, at("2026-11-13T19:37:00Z"), at("2026-11-16T21:23:00Z")).map((d) => d.toISOString());
    expect(starts).toEqual(["2026-11-13T19:37:00.000Z", "2026-11-13T21:23:00.000Z", "2026-11-16T19:37:00.000Z", "2026-11-16T21:23:00.000Z"]);
  });
  it("leaves out a start before the first moment", () => {
    expect(startsBetween(slots, at("2026-11-16T19:38:00Z"), at("2026-11-16T22:00:00Z")).map((d) => d.toISOString())).toEqual(["2026-11-16T21:23:00.000Z"]);
  });
});

describe("matchStarts", () => {
  const starts = [at("2026-11-16T19:37:00Z"), at("2026-11-16T21:23:00Z")];
  const after = at("2026-11-17T19:37:00Z");
  it("gives a run to one start only: one run that ends at 02:38 covers one of the two starts, never both", () => {
    const rows = matchStarts(starts, [at("2026-11-17T02:38:00Z")], after);
    expect(rows.filter((r) => r.run !== null)).toHaveLength(1);
  });
  it("takes runs oldest first and gives each the latest start still without a run: two late runs cover both starts", () => {
    const rows = matchStarts(starts, [at("2026-11-17T04:02:00Z"), at("2026-11-17T02:38:00Z")], after);
    expect(rows.map((r) => r.run?.toISOString())).toEqual(["2026-11-17T04:02:00.000Z", "2026-11-17T02:38:00.000Z"]);
  });
  it("covers both when each has its own run", () => {
    const rows = matchStarts(starts, [at("2026-11-17T02:38:00Z"), at("2026-11-17T04:02:00Z")], after);
    expect(rows.every((r) => r.run !== null)).toBe(true);
  });
  it("does not count a run that ended before the start", () => {
    expect(matchStarts(starts, [at("2026-11-16T10:00:00Z")], after).map((r) => r.run)).toEqual([null, null]);
  });
  it("counts a run up to the next start plus the allowance, and not after", () => {
    const limit = after.getTime() + GRACE_HOURS * 3_600_000;
    expect(matchStarts([starts[1]!], [new Date(limit)], after)[0]?.run).not.toBeNull();
    expect(matchStarts([starts[1]!], [new Date(limit + 1)], after)[0]?.run).toBeNull();
  });
});

describe("jobStatus", () => {
  const now = at("2026-11-18T13:00:00Z"); // Wednesday
  const options = spec("options-snapshot");

  it("states the allowance as nine hours and judges nine days", () => {
    expect(GRACE_HOURS).toBe(9);
    expect(JUDGE_DAYS).toBe(9);
  });

  it("is on time when every start past its allowance has a run, and says which start it was judged by", () => {
    // Two runs after each weekday's starts (Nov 9 to 13 and 16 to 17), each ending hours after its start, the newest first.
    const times = ["18", "17", "14", "13", "12", "11", "10"].flatMap((day) => [`2026-11-${day}T03:00:00Z`, `2026-11-${day}T01:30:00Z`]);
    const s = jobStatus(options, job(times), [], now);
    expect(s.state).toBe("on time");
    expect(s.due?.toISOString()).toBe("2026-11-17T21:23:00.000Z");
    expect(s.missed).toEqual([]);
    expect(s.judged).toBeGreaterThan(8);
  });

  it("is late when the latest start past its allowance has no run", () => {
    // Tuesday's two runs never happened: the newest commit is Tuesday 02:38.
    const s = jobStatus(options, job(["2026-11-17T04:02:00Z", "2026-11-17T02:38:00Z"]), [], now);
    expect(s.state).toBe("late");
    expect(s.missed.map((d) => d.toISOString())).toContain("2026-11-17T21:23:00.000Z");
    expect(s.lastRun?.toISOString()).toBe("2026-11-17T04:02:00.000Z");
  });

  it("sees a skipped run behind a later one: the 21:23 run did not happen and the 19:37 run ended after it was due", () => {
    // Monday's 21:23 run was skipped; Tuesday's two ran.
    const s = jobStatus(options, job(["2026-11-18T03:00:00Z", "2026-11-18T01:53:00Z", "2026-11-17T02:38:00Z"]), [], now);
    expect(s.missed.length).toBeGreaterThanOrEqual(1);
    expect(s.state === "skipped" || s.state === "late").toBe(true);
  });

  it("is 'skipped' when an earlier start has no run but the latest does", () => {
    const daily = jobStatus(spec("daily-data"), job(["2026-11-18T04:59:00Z", "2026-11-14T03:49:00Z", "2026-11-13T03:48:00Z"], { cron: DAILY_CRON }, null), [], now);
    // Monday's start (Nov 16) has no run between it and Tuesday's; Tuesday's ran at Nov 18 04:59.
    expect(daily.state).toBe("skipped");
    expect(daily.missed.map((d) => d.toISOString())).toContain("2026-11-16T23:45:00.000Z");
    expect(daily.due?.toISOString()).toBe("2026-11-17T23:45:00.000Z");
  });

  it("does not count a run started by hand or by a push as a scheduled run", () => {
    const manual = job(["2026-11-18T03:00:00Z"], { recent: [{ sha: "x", committed: "2026-11-18T03:00:00Z", trigger: "workflow_dispatch" }] });
    expect(jobStatus(options, manual, [], now).state).toBe("late");
    const push = job(["2026-11-18T03:00:00Z"], { recent: [{ sha: "x", committed: "2026-11-18T03:00:00Z", trigger: "push" }] });
    expect(jobStatus(options, push, [], now).state).toBe("late");
  });

  it("counts a run whose trigger the commit does not say (the daily job's)", () => {
    const s = jobStatus(spec("daily-data"), job(["2026-11-18T04:59:00Z", "2026-11-17T05:31:00Z", "2026-11-14T03:49:00Z", "2026-11-13T03:48:00Z", "2026-11-12T04:31:00Z", "2026-11-11T03:19:00Z", "2026-11-10T05:06:00Z"], { cron: DAILY_CRON }, null), [], now);
    expect(s.state).toBe("on time");
  });

  it("is late with no commit at all while history is available: every start is missed", () => {
    const s = jobStatus(options, job([]), [], now);
    expect(s.state).toBe("late");
    expect(s.lastRun).toBeNull();
    expect(s.age).toBeNull();
  });

  it("is 'by hand' when the workflow has no schedule, with or without runs, and never late", () => {
    expect(jobStatus(spec("sec-collect"), job([], { scheduled: false, cron: [] }), [], now).state).toBe("by hand");
    expect(jobStatus(spec("sec-collect"), job(["2026-10-01T00:00:00Z"], { scheduled: false, cron: [] }), [], now).state).toBe("by hand");
  });

  it("is 'unknown' when the history could not be read, the workflow could not, the schedule is not understood, or the job is missing", () => {
    expect(jobStatus(options, job([], { history_available: false }), [], now).state).toBe("unknown");
    expect(jobStatus(options, job([], { scheduled: null, cron: [] }), [], now).state).toBe("unknown");
    expect(jobStatus(options, job(["2026-11-18T03:00:00Z"], { cron: ["*/15 * * * *"] }), [], now).state).toBe("unknown");
    expect(jobStatus(options, undefined, [], now).state).toBe("unknown");
    expect(jobStatus(options, null, [], now).state).toBe("unknown");
  });

  it("uses a snapshot run's real start for the option snapshots, where the data holds it, and still tells when the run ended", () => {
    // The commit at 03:00 ended a run that started at 02:30: the run is placed at 02:30 and still shown as ending at 03:00.
    const s = jobStatus(options, job(["2026-11-18T03:00:00Z"]), [{ started_utc: "2026-11-18T02:30:00Z" }], now);
    expect(s.lastRun?.toISOString()).toBe("2026-11-18T03:00:00.000Z");
    expect(s.due?.toISOString()).toBe("2026-11-17T21:23:00.000Z");
    // Only one run in nine days: the latest start has it, the earlier ones do not.
    expect(s.state).toBe("skipped");
    expect(s.missed.map((d) => d.toISOString())).toContain("2026-11-17T19:37:00.000Z");
  });

  it("tells the age of the last run in words", () => {
    expect(jobStatus(spec("daily-data"), job(["2026-11-18T04:59:00Z"], { cron: DAILY_CRON }, null), [], now).age).toBe(`8${NB}hours`);
  });
});

describe("jobStatuses", () => {
  const now = at("2026-11-18T13:00:00Z");
  it("is 'unknown' for every scheduled job when the payload has no jobs, never late", () => {
    expect(jobStatuses(null, [], now).map((s) => s.state)).toEqual(["unknown", "unknown", "unknown"]);
    expect(jobStatuses({}, [], now).map((s) => s.state)).toEqual(["unknown", "unknown", "unknown"]);
  });
});

describe("the real payload", () => {
  const health = healthJson as unknown as { generated_at_utc: string; jobs: Record<string, Job>; snapshots: { started_utc: string }[] };
  it("has every scheduled start of the last nine days covered, and the job run by hand left alone", () => {
    const statuses = jobStatuses(health.jobs, health.snapshots, at(health.generated_at_utc));
    expect(statuses.map((s) => s.state)).toEqual(["on time", "on time", "by hand"]);
    expect(statuses[0]!.judged).toBeGreaterThanOrEqual(14);
    expect(statuses[1]!.judged).toBeGreaterThanOrEqual(7);
    expect(pipelineVerdict(statuses)).toBe("Both scheduled jobs ran each time they were due.");
  });
  it("sees a day of skipped runs: drop the commits of one day and the job is no longer on time", () => {
    const jobs = structuredClone(health.jobs);
    const o = jobs["options-snapshot"]!;
    o.recent = o.recent.filter((c) => !c.committed.startsWith("2026-11-13"));
    const s = jobStatuses(jobs, [], at(health.generated_at_utc))[0]!;
    expect(["skipped", "late"]).toContain(s.state);
    expect(s.missed.length).toBe(2);
  });
});

describe("pipelineVerdict", () => {
  const status = (key: string, state: JobStatus["state"]): JobStatus => ({ spec: spec(key), state, cron: [], lastRun: null, age: null, due: null, missed: [], judged: 0 });
  const two = (a: JobStatus["state"], b: JobStatus["state"]) => [status("options-snapshot", a), status("daily-data", b), status("sec-collect", "by hand")];

  it("says both scheduled jobs ran each time they were due", () => {
    expect(pipelineVerdict(two("on time", "on time"))).toBe("Both scheduled jobs ran each time they were due.");
  });
  it("names the one late job, in the singular, and both in the plural", () => {
    expect(pipelineVerdict(two("on time", "late"))).toBe("1 of 2 scheduled jobs is late: daily data.");
    expect(pipelineVerdict(two("late", "late"))).toBe("2 of 2 scheduled jobs are late: option snapshots and daily data.");
  });
  it("names a job that skipped a run but is on time now", () => {
    expect(pipelineVerdict(two("skipped", "on time"))).toBe("1 of 2 scheduled jobs skipped a run: option snapshots.");
    expect(pipelineVerdict(two("skipped", "skipped"))).toBe("2 of 2 scheduled jobs skipped runs: option snapshots and daily data.");
  });
  it("says both when one is late and the other skipped a run", () => {
    expect(pipelineVerdict(two("late", "skipped"))).toBe("1 of 2 scheduled jobs is late: option snapshots; daily data also skipped an earlier run.");
  });
  it("says job history is not available when no scheduled job can be judged, never that they are late", () => {
    expect(pipelineVerdict(two("unknown", "unknown"))).toBe("Job history is not available.");
    expect(pipelineVerdict([status("sec-collect", "by hand")])).toBe("Job history is not available.");
    expect(pipelineVerdict([])).toBe("Job history is not available.");
  });
  it("says only what is known when one job can be judged and the other cannot", () => {
    expect(pipelineVerdict(two("on time", "unknown"))).toBe("1 of 2 scheduled jobs ran each time they were due; the other is not known.");
  });
  it("says the scheduled job, in the singular, when one is scheduled", () => {
    expect(pipelineVerdict([status("daily-data", "on time"), status("sec-collect", "by hand")])).toBe("The scheduled job ran each time it was due.");
  });
  it("lists three late jobs with commas when more are scheduled", () => {
    const third = { ...spec("daily-data"), inSentence: "third" };
    expect(pipelineVerdict([status("options-snapshot", "late"), status("daily-data", "late"), { ...status("daily-data", "late"), spec: third }])).toBe("3 of 3 scheduled jobs are late: option snapshots, daily data and third.");
  });
});

describe("words", () => {
  it("writes a schedule in UTC from the cron lines, grouped by days", () => {
    expect(scheduleText(OPTIONS_CRON, true)).toBe(`Weekdays at 19:37 and 21:23${NB}UTC`);
    expect(scheduleText(DAILY_CRON, true)).toBe(`Weekdays at 23:45${NB}UTC`);
    expect(scheduleText(["0 6 * * *"], true)).toBe(`Every day at 06:00${NB}UTC`);
    expect(scheduleText(["0 12 * * 5"], true)).toBe(`Fridays at 12:00${NB}UTC`);
    expect(scheduleText(["0 12 * * 1,3"], true)).toBe(`Mondays and Wednesdays at 12:00${NB}UTC`);
  });
  it("says run by hand for a job with no schedule, and null for one it does not understand", () => {
    expect(scheduleText([], false)).toBe("Run by hand");
    expect(scheduleText(["*/5 * * * *"], true)).toBeNull();
    expect(scheduleText(null, null)).toBeNull();
  });
  it("puts GitHub's trigger names in words", () => {
    expect(triggerText("schedule")).toBe("scheduled");
    expect(triggerText("workflow_dispatch")).toBe("by hand");
    expect(triggerText("push")).toBe("after a code change");
    expect(triggerText("repository_dispatch")).toBe("repository dispatch");
  });
});

describe("jobsLead and LATE_RULE", () => {
  const now = at("2026-11-17T17:07:22Z");
  const states = (a: JobStatus["state"], b: JobStatus["state"], c: JobStatus["state"]): JobStatus[] =>
    [a, b, c].map((state, i) => ({ spec: JOBS[i]!, state, cron: [], lastRun: null, age: null, due: null, missed: [], judged: 0 }));
  it("says which jobs run on a schedule and when the judgement was made", () => {
    expect(jobsLead(states("on time", "on time", "by hand"), now)).toBe(`2 of the 3 jobs run on a schedule; SEC collection is run by hand. Judged Nov\u00A017,\u00A017:07${NB}UTC, when the data on this page was built.`);
  });
  it("says all run on a schedule when none is by hand", () => {
    expect(jobsLead(states("on time", "on time", "on time"), now)).toMatch(/^All 3 jobs run on a schedule\./);
  });
  it("states the rule in two short sentences: each start needs a run, and a run's time is when it ended", () => {
    expect(LATE_RULE.split(". ")).toHaveLength(2);
    expect(LATE_RULE).toContain("Each scheduled start needs its own run");
    expect(LATE_RULE).toContain("9 hours");
    expect(LATE_RULE).toContain("when it ended, not when it started");
  });
});

describe("jobsAlert (the nav's mark on the Data link)", () => {
  type HealthPayload = Parameters<typeof jobsAlert>[0] & object;
  const health = healthJson as unknown as HealthPayload["data"];
  const result = (data: HealthPayload["data"], generatedAt: string | null = data.generated_at_utc): HealthPayload => ({ data, source: "live", generatedAt, dataAsOf: data.data_as_of });
  const withJobs = (jobs: Record<string, Partial<Job> | null>): HealthPayload["data"] => ({ ...health, jobs: { ...health.jobs, ...jobs } as HealthPayload["data"]["jobs"] });
  const CLOCK = at("2026-11-18T13:51:15Z").getTime();
  // A day after the fixture was built: the starts of Nov 18 are judged, and neither scheduled job has a run after them.
  const DAY_LATER = "2026-11-19T13:51:15Z";

  it("says nothing when every scheduled start has a run (the fixture as it was built)", () => {
    expect(jobsAlert(result(health), false, CLOCK)).toBeNull();
  });
  it("names the late jobs, as the data page names them, when their latest start has no run", () => {
    expect(jobsAlert(result(health, DAY_LATER), false, CLOCK)).toBe("option snapshots and daily data late");
  });
  it("says nothing for a job that skipped an earlier run and has run since: it is working now, and the data page reports the skip", () => {
    const daily = health.jobs["daily-data"]!;
    const recent = daily.recent.filter((_, i) => i !== 2);
    const data = withJobs({ "daily-data": { ...daily, recent } });
    expect(pipelineVerdict(jobStatuses(data.jobs, data.snapshots, at(health.generated_at_utc)))).toBe("1 of 2 scheduled jobs skipped a run: daily data.");
    expect(jobsAlert(result(data), false, CLOCK)).toBeNull();
  });
  it("names only the late job when another skipped a run", () => {
    // A day on, both are late; give the option snapshots their runs for Nov 18 and drop an earlier one: late becomes skipped.
    const options = health.jobs["options-snapshot"]!;
    const recent = [{ sha: "n2", committed: "2026-11-19T04:10:00Z", trigger: "schedule" }, { sha: "n1", committed: "2026-11-19T02:30:00Z", trigger: "schedule" }, ...options.recent.filter((_, i) => i !== 4)];
    const data = withJobs({ "options-snapshot": { ...options, committed: "2026-11-19T04:10:00Z", recent } as Partial<Job> });
    const statuses = jobStatuses(data.jobs, [], at(DAY_LATER));
    expect(statuses.map((s) => s.state)).toEqual(["skipped", "late", "by hand"]);
    expect(jobsAlert(result({ ...data, snapshots: [] }, DAY_LATER), false, CLOCK)).toBe("daily data late");
  });
  it("agrees with the data page's own judgement, judged at the payload's time, not the clock", () => {
    const statuses = jobStatuses(health.jobs, health.snapshots, at(DAY_LATER));
    expect(pipelineVerdict(statuses)).toBe("2 of 2 scheduled jobs are late: option snapshots and daily data.");
    // The clock a week on changes nothing: a payload is judged at the moment it was built.
    expect(jobsAlert(result(health), false, CLOCK + 7 * 86_400_000)).toBeNull();
  });
  it("judges by the clock only when the payload has no time", () => {
    expect(jobsAlert(result(health, null), false, at(DAY_LATER).getTime())).toBe("option snapshots and daily data late");
  });
  it("never marks a job run by hand, however long since it last ran", () => {
    expect(health.jobs["sec-collect"]?.scheduled).toBe(false);
    const byHand = { scheduled: false, cron: [] };
    // A day on, both scheduled jobs would be late; run by hand, neither can be.
    expect(jobsAlert(result(withJobs({ "options-snapshot": { ...health.jobs["options-snapshot"], ...byHand }, "daily-data": { ...health.jobs["daily-data"], ...byHand } }), DAY_LATER), false, CLOCK)).toBeNull();
  });
  it("never marks a job whose state is not known: no history, a schedule it cannot read, or a job the payload left out", () => {
    const late = (jobs: Record<string, Partial<Job> | null>) => jobsAlert(result(withJobs(jobs), DAY_LATER), false, CLOCK);
    const unknown = { history_available: false };
    expect(late({ "options-snapshot": { ...health.jobs["options-snapshot"], ...unknown }, "daily-data": { ...health.jobs["daily-data"], ...unknown } })).toBeNull();
    expect(late({ "options-snapshot": { ...health.jobs["options-snapshot"], cron: ["*/15 * * * *"] }, "daily-data": null })).toBeNull();
    expect(jobsAlert(result({ ...health, jobs: null } as unknown as HealthPayload["data"], DAY_LATER), false, CLOCK)).toBeNull();
  });
  it("never marks a processed-data rebuild: only jobs count", () => {
    // The fixture's processed tables need a rebuild, and the data page says so; the nav does not.
    expect(health.processed.rebuild_needed).toBe(true);
    expect(jobsAlert(result(health), false, CLOCK)).toBeNull();
  });
  // Shapes the client's top-level check lets through. The nav sits above every page's error boundary: each is "nothing to say".
  const options = health.jobs["options-snapshot"]!;
  it.each<[string, () => HealthPayload["data"]]>([
    ["a commit that is null", () => withJobs({ "options-snapshot": { ...options, recent: [null, ...options.recent] } as unknown as Partial<Job> })],
    ["commits that are an object", () => withJobs({ "options-snapshot": { ...options, recent: {} } as unknown as Partial<Job> })],
    ["snapshots that are an object", () => ({ ...health, snapshots: {} }) as unknown as HealthPayload["data"]],
    ["a snapshot that is null", () => ({ ...health, snapshots: [null, ...health.snapshots] }) as unknown as HealthPayload["data"]],
    ["a cron that is a number", () => withJobs({ "options-snapshot": { ...options, cron: 7 } as unknown as Partial<Job> })],
  ])("never throws on a payload with %s", (_, build) => {
    expect(() => jobsAlert(result(build(), DAY_LATER), false, CLOCK)).not.toThrow();
    expect(jobsAlert(result(build(), DAY_LATER), false, CLOCK)).toBeNull();
  });
  it("says nothing while the payload loads, or when it failed", () => {
    expect(jobsAlert(undefined, false, CLOCK)).toBeNull();
    expect(jobsAlert(undefined, true, CLOCK)).toBeNull();
    expect(jobsAlert(result(health, DAY_LATER), true, CLOCK)).toBeNull();
  });
});
