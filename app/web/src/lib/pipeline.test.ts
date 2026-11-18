import { describe, expect, it } from "vitest";
import { GRACE_HOURS, JOBS, LATE_RULE, jobsLead, jobStatus, jobStatuses, newestSlot, pipelineVerdict, scheduleText, triggerText } from "./pipeline";

const at = (iso: string) => new Date(iso);
const daily = JOBS.find((j) => j.key === "daily-data")!;
const options = JOBS.find((j) => j.key === "options-snapshot")!;
const sec = JOBS.find((j) => j.key === "sec-collect")!;

describe("newestSlot", () => {
  it("is the latest start already past on the same weekday", () => {
    expect(newestSlot(options.slots, at("2026-11-17T20:00:00Z"))).toEqual(at("2026-11-17T19:37:00Z"));
    expect(newestSlot(options.slots, at("2026-11-17T21:23:00Z"))).toEqual(at("2026-11-17T21:23:00Z"));
    expect(newestSlot(options.slots, at("2026-11-17T22:00:00Z"))).toEqual(at("2026-11-17T21:23:00Z"));
  });
  it("is the previous weekday's last start before the first one of the day", () => {
    expect(newestSlot(options.slots, at("2026-11-17T10:00:00Z"))).toEqual(at("2026-11-16T21:23:00Z"));
  });
  it("skips the weekend: Monday morning looks back to Friday", () => {
    expect(newestSlot(daily.slots, at("2026-11-16T10:00:00Z"))).toEqual(at("2026-11-13T23:45:00Z"));
    expect(newestSlot(daily.slots, at("2026-11-15T12:00:00Z"))).toEqual(at("2026-11-13T23:45:00Z"));
  });
  it("is null for a job with no schedule", () => {
    expect(newestSlot(null, at("2026-11-17T10:00:00Z"))).toBeNull();
  });
});

describe("jobStatus", () => {
  it("states the grace as nine hours", () => {
    expect(GRACE_HOURS).toBe(9);
  });

  it("is on time when the job committed after its newest due start", () => {
    // Tuesday 16:48 UTC: the Monday 23:45 start is 17 hours old (due); the commit at Tuesday 05:31 follows it.
    const s = jobStatus(daily, "2026-11-17T05:31:33Z", at("2026-11-17T16:48:00Z"));
    expect(s.state).toBe("on time");
    expect(s.age).toBe("11\u00A0hours");
  });

  it("is late when the newest due start has no commit after it", () => {
    // Tuesday 16:48: due start is Monday 23:45; the newest commit is Friday's.
    expect(jobStatus(daily, "2026-11-14T03:49:45Z", at("2026-11-17T16:48:00Z")).state).toBe("late");
  });

  it("is not late within the grace, even with no commit after the start", () => {
    // Monday 23:45 start, now Tuesday 08:44 (8h59m later): not yet due. Nine hours exactly is due.
    expect(jobStatus(daily, "2026-11-14T03:49:45Z", at("2026-11-17T08:44:00Z")).state).toBe("on time");
    expect(jobStatus(daily, "2026-11-14T03:49:45Z", at("2026-11-17T08:45:00Z")).state).toBe("late");
  });

  it("counts a commit at the very start time as on time", () => {
    expect(jobStatus(daily, "2026-11-16T23:45:00Z", at("2026-11-17T16:48:00Z")).state).toBe("on time");
  });

  it("reads a commit time written with an offset", () => {
    expect(jobStatus(daily, "2026-11-17T00:31:33-05:00", at("2026-11-17T16:48:00Z")).state).toBe("on time");
  });

  it("is late when the API holds no commit for this job in its window", () => {
    const s = jobStatus(options, undefined, at("2026-11-17T16:48:00Z"));
    expect(s).toMatchObject({ state: "late", lastRun: null, age: null });
  });

  it("is on time over a weekend when Friday's runs committed", () => {
    // Sunday noon: Friday 23:45 is due; Saturday 03:49 commit follows it.
    expect(jobStatus(daily, "2026-11-14T03:49:45Z", at("2026-11-15T12:00:00Z")).state).toBe("on time");
  });

  it("judges the option snapshots by their latest start, one run of two counting", () => {
    // Tuesday 16:48: due start is Monday 21:23. Last commit Tuesday 04:02 follows it.
    expect(jobStatus(options, "2026-11-17T04:02:49Z", at("2026-11-17T16:48:00Z")).state).toBe("on time");
    // Last commit Monday 20:00 precedes the 21:23 start: late once 9 hours have passed (06:23 Tuesday).
    expect(jobStatus(options, "2026-11-16T20:00:00Z", at("2026-11-17T16:48:00Z")).state).toBe("late");
  });

  it("never calls a job that is run by hand late, with or without a commit", () => {
    expect(jobStatus(sec, undefined, at("2026-11-17T16:48:00Z")).state).toBe("by hand");
    expect(jobStatus(sec, "2026-10-01T00:00:00Z", at("2026-11-17T16:48:00Z")).state).toBe("by hand");
  });

  it("treats an unreadable commit time as no commit", () => {
    expect(jobStatus(daily, "yesterday", at("2026-11-17T16:48:00Z")).state).toBe("late");
  });
});

describe("jobStatus due", () => {
  it("gives the start the job is judged against: the newest scheduled start that is more than nine hours old", () => {
    // Tuesday 16:48 UTC: nine hours back is 07:48, so the newest start before it is Monday 23:45.
    expect(jobStatus(daily, "2026-11-17T05:31:33Z", at("2026-11-17T16:48:00Z")).due).toEqual(at("2026-11-16T23:45:00Z"));
    expect(jobStatus(options, "2026-11-17T04:02:49Z", at("2026-11-17T16:48:00Z")).due).toEqual(at("2026-11-16T21:23:00Z"));
  });
  it("has none for a job run by hand", () => {
    expect(jobStatus(sec, undefined, at("2026-11-17T16:48:00Z")).due).toBeNull();
  });
});

describe("a skipped run behind a later one", () => {
  it("is not seen: the rule judges the newest commit only, which is why the page says the newest run is on time", () => {
    // The 21:23 run on Monday was skipped, but the 19:37 run committed at 02:38 on Tuesday, after 21:23: on time.
    expect(jobStatus(options, "2026-11-17T02:38:28Z", at("2026-11-17T16:48:00Z")).state).toBe("on time");
  });
});

describe("pipelineVerdict", () => {
  const now = at("2026-11-17T16:48:00Z");
  const commits = (over: Record<string, string> = {}) => ({
    "options-snapshot": { committed: "2026-11-17T04:02:49Z" },
    "daily-data": { committed: "2026-11-17T05:31:33Z" },
    ...Object.fromEntries(Object.entries(over).map(([k, v]) => [k, { committed: v }])),
  });

  it("says only what is known when no scheduled job is late: the newest run of each is on time", () => {
    expect(pipelineVerdict(jobStatuses(commits(), now))).toBe("The newest run of each scheduled job is on time.");
  });

  it("names the one late job, in the singular", () => {
    expect(pipelineVerdict(jobStatuses(commits({ "daily-data": "2026-11-14T03:49:45Z" }), now))).toBe("1 of 2 scheduled jobs is late: daily data.");
  });

  it("names both late jobs, in the plural", () => {
    expect(pipelineVerdict(jobStatuses(commits({ "daily-data": "2026-11-14T03:49:45Z", "options-snapshot": "2026-11-14T03:49:45Z" }), now))).toBe("2 of 2 scheduled jobs are late: option snapshots and daily data.");
  });

  it("says job history is not available when no job has a commit at all, not that both are late", () => {
    const statuses = jobStatuses({}, now);
    expect(statuses.map((s) => s.state)).toEqual(["unknown", "unknown", "by hand"]);
    expect(pipelineVerdict(statuses)).toBe("Job history is not available.");
    expect(pipelineVerdict(jobStatuses({ "options-snapshot": null }, now))).toBe("Job history is not available.");
  });

  it("calls a job with no commit late when the other job has one: the history is there, and this job is missing from it", () => {
    const statuses = jobStatuses({ "daily-data": { committed: "2026-11-17T05:31:33Z" } }, now);
    expect(statuses.map((s) => s.state)).toEqual(["late", "on time", "by hand"]);
    expect(pipelineVerdict(statuses)).toBe("1 of 2 scheduled jobs is late: option snapshots.");
  });

  it("says the newest run of the scheduled job, in the singular, when one job is scheduled", () => {
    expect(pipelineVerdict([jobStatus(daily, "2026-11-17T05:31:33Z", now), jobStatus(sec, undefined, now)])).toBe("The newest run of the scheduled job is on time.");
  });

  it("lists three late jobs with commas when more are scheduled", () => {
    const extra = { ...daily, key: "daily-data" as const, inSentence: "third" };
    const statuses = [jobStatus(options, "2026-11-01T00:00:00Z", now), jobStatus(daily, "2026-11-01T00:00:00Z", now), jobStatus(extra, "2026-11-01T00:00:00Z", now)];
    expect(pipelineVerdict(statuses)).toBe("3 of 3 scheduled jobs are late: option snapshots, daily data and third.");
  });
});

describe("jobsLead and LATE_RULE", () => {
  it("says which jobs run on a schedule and when the judgement was made", () => {
    expect(jobsLead(at("2026-11-17T17:07:22Z"))).toBe(`2 of the 3 jobs run on a schedule; SEC collection is run by hand. Judged Nov 17, 17:07\u00A0UTC, when the data on this page was built.`);
  });
  it("states the rule in two short sentences, the second saying a skipped run can hide behind a later one", () => {
    expect(LATE_RULE.split(". ")).toHaveLength(2);
    expect(LATE_RULE).toContain("once that start is 9 hours old");
    expect(LATE_RULE).toContain("a skipped run can hide behind a later one");
  });
});

describe("words", () => {
  it("writes a schedule in UTC, and a job with none as run by hand", () => {
    expect(scheduleText(options.slots)).toBe("Weekdays at 19:37 and 21:23\u00A0UTC");
    expect(scheduleText(daily.slots)).toBe("Weekdays at 23:45\u00A0UTC");
    expect(scheduleText(null)).toBe("Run by hand");
  });
  it("puts GitHub's trigger names in words", () => {
    expect(triggerText("schedule")).toBe("scheduled");
    expect(triggerText("workflow_dispatch")).toBe("by hand");
    expect(triggerText("push")).toBe("after a code change");
    expect(triggerText("repository_dispatch")).toBe("repository dispatch");
  });
});
