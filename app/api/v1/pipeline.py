"""What `/api/v1/health` adds to V0's health section: each scheduled job's recent runs and its schedule,
and whether the processed table exists at all.

Jobs
  The three jobs commit their results to the repository when a run finishes, so their commits are the
  run record. V0 (`app.api.data.bot_runs`) keeps only the newest commit per job. Here each job also
  carries every commit of the last RECENT_DAYS days (newest first) with the trigger parsed from the commit
  subject, and its cron lines read from `.github/workflows/*.yml`, so the client judges each scheduled
  start itself and hard-codes nothing.

  Trigger: only the options-snapshot job writes it, as a trailing "(schedule)", "(push)" or
  "(workflow_dispatch)" (its GITHUB_EVENT_NAME); the other jobs' subjects do not, so theirs is null.

  History: a run that cannot be read must never look like "no runs". `read_history` returns None when git
  cannot answer (git missing, not a repository, or a shallow clone, whose history stops short of the
  window), and every job then says `history_available: false` with an empty `recent`.

  Schedule: the workflow files are read with a small line reader, not a YAML library (none is installed
  here and the files are plain). It understands the shape GitHub documents and these files use,
  `on:` > `schedule:` > a list of `cron:` entries, block or flow style, quoted or not.

Processed table
  `table_present` is false when data/processed/model_table.csv is missing, has no rows or cannot be read.
  V0's `processed_stale` returns no tickers in all those cases, which alone looks like "no rebuild needed".

Standard library and pandas only, so the logic is tested in CI without FastAPI or pydantic.
"""
from __future__ import annotations

import re
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable

from .. import data
from .paths import ROOT

RECENT_DAYS = 10
WORKFLOWS = ROOT / ".github" / "workflows"
# job (workflow name) -> start of the subject of the commit it makes. Stricter than V0's prefix for the SEC
# job ("sec" would also match any human commit that happens to start with those letters).
SUBJECT_PREFIX = {"options-snapshot": "options snapshot", "daily-data": "daily-data", "sec-collect": "sec-collect"}
TRIGGERS = ("schedule", "push", "workflow_dispatch")
TRIGGER_AT_END = re.compile(r"\((" + "|".join(TRIGGERS) + r")\)\s*$")

Git = Callable[..., "str | None"]


# ------------------------------------------------------------------------------------ git history
def run_git(*args: str) -> str | None:
    """Output of `git <args>` in the repository, or None when it fails (git missing, not a repository, a
    bad ref, a timeout). Unlike `data.git`, a failure is not the same as empty output."""
    try:
        done = subprocess.run(["git", *args], cwd=data.ROOT, capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout.strip() if done.returncode == 0 else None


def parse_trigger(subject: str) -> str | None:
    """'schedule', 'push' or 'workflow_dispatch' when the subject ends in it in brackets, else None."""
    m = TRIGGER_AT_END.search(subject)
    return m.group(1) if m else None


def parse_log(text: str) -> list[dict]:
    """`git log --format=%h%x09%cI%x09%s` lines -> dicts (sha, committed, subject). A line without the
    three tab-separated parts, or whose time is not ISO 8601, is skipped."""
    out = []
    for line in text.splitlines():
        parts = line.split("\t", 2)
        if len(parts) != 3 or not parts[0]:
            continue
        try:
            datetime.fromisoformat(parts[1])
        except ValueError:
            continue
        out.append({"sha": parts[0], "committed": parts[1], "subject": parts[2]})
    return out


def read_history(now_utc: datetime, days: int = RECENT_DAYS, git: Git = run_git) -> list[dict] | None:
    """Commits from `days` days before `now_utc` up to `now_utc` (sha, committed, subject; unsorted), or
    None when the history cannot be read (see the module docstring).

    Like V0, origin/main is read first and the checked-out history is the fallback when origin/main has
    nothing in the window (or does not exist). The window is measured from the build time, not the
    clock, so a build made for a fixed time is reproducible.
    """
    now = now_utc.astimezone(timezone.utc)
    shallow = git("rev-parse", "--is-shallow-repository")
    if shallow is None or shallow == "true":
        return None
    window = [f"--since={(now - timedelta(days=days)).strftime('%Y-%m-%dT%H:%M:%SZ')}",
              f"--until={now.strftime('%Y-%m-%dT%H:%M:%SZ')}", "--format=%h%x09%cI%x09%s"]
    main = git("log", *window, "origin/main")
    head = git("log", *window, "HEAD") if not main else None
    if main is None and head is None:
        return None
    return parse_log(main or head or "")


def sort_newest_first(commits: list[dict]) -> list[dict]:
    """By commit time, newest first (stable). `git log` is by ancestry, which a merge can put out of order."""
    return sorted(commits, key=lambda c: datetime.fromisoformat(c["committed"]), reverse=True)


# ------------------------------------------------------------------------------------ schedules
# A quoted value, or a plain one (which may hold spaces, as a cron line does) up to the end of the line or,
# in flow style, the next , } or ].
CRON = re.compile(r"""\bcron\s*:\s*(?:"([^"]*)"|'([^']*)'|([^,}\]#]+?))\s*(?=[,}\]]|$)""")


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _is_key(line: str, key: str) -> re.Match | None:
    return re.match(rf"""^\s*(?:{key}|"{key}"|'{key}')\s*:(.*)$""", line)


def parse_workflow(text: str) -> tuple[str | None, list[str]]:
    """(workflow name, cron lines) of one workflow file: the top-level `name:` (None when absent) and every
    `cron:` of `on:` > `schedule:`, in file order. A `cron:` elsewhere (a comment, a step's text) is not one."""
    lines = [ln.split(" #", 1)[0].rstrip() if not ln.lstrip().startswith("#") else "" for ln in text.splitlines()]
    name = None
    for ln in lines:
        m = re.match(r"""^name\s*:\s*(?:"([^"]*)"|'([^']*)'|(.*?))\s*$""", ln)
        if m:
            name = next(g for g in m.groups() if g is not None) or None
            break
    crons: list[str] = []
    in_on = False
    sched_indent: int | None = None
    for ln in lines:
        if not ln.strip():
            continue
        ind = _indent(ln)
        if ind == 0:                                             # a top-level key opens or closes the on: block
            in_on, sched_indent = bool(_is_key(ln, "on")), None
            continue
        if not in_on:
            continue
        if sched_indent is not None:
            keeps = ind > sched_indent or (ind == sched_indent and ln.lstrip().startswith("- "))
            if keeps:
                crons += [next(g for g in m.groups() if g is not None) for m in CRON.finditer(ln)]
                continue
            sched_indent = None
        m = _is_key(ln, "schedule")
        if m:
            sched_indent = ind
            crons += [next(g for g in c.groups() if g is not None) for c in CRON.finditer(m.group(1))]   # flow style on the key's line
    return name, crons


def schedules(workflows: Path = WORKFLOWS) -> dict[str, tuple[bool | None, list[str]]]:
    """Workflow name -> (scheduled, cron lines) for every workflow file in `workflows`. A file that cannot be
    read is left out (the caller then reports `scheduled: null`)."""
    out = {}
    for path in sorted([*workflows.glob("*.yml"), *workflows.glob("*.yaml")]):
        try:
            name, crons = parse_workflow(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError):
            continue
        out[name or path.stem] = (bool(crons), crons)
    return out


# ------------------------------------------------------------------------------------ the payload parts
def jobs(now_utc: datetime, git: Git = run_git, workflows: Path = WORKFLOWS) -> dict[str, dict]:
    """The `jobs` object of the health payload: one entry per job, always, keyed by job name.

    `sha`/`committed`/`subject` are the newest commit in the window (V0's field set; None when there is
    none), `recent` all of them with their trigger, newest first.
    """
    history = read_history(now_utc, git=git)
    plans = schedules(workflows)
    out = {}
    for job, prefix in SUBJECT_PREFIX.items():
        mine = sort_newest_first([c for c in history or [] if c["subject"].startswith(prefix)])
        scheduled, cron = plans.get(job, (None, []))
        newest = mine[0] if mine else None
        out[job] = {"sha": newest["sha"] if newest else None, "committed": newest["committed"] if newest else None,
                    "subject": newest["subject"] if newest else None,
                    "recent": [{"sha": c["sha"], "committed": c["committed"], "trigger": parse_trigger(c["subject"])}
                               for c in mine],
                    "scheduled": scheduled, "cron": cron, "history_available": history is not None}
    return out


def table_present(processed: Path | None = None) -> bool:
    """True when model_table.csv exists, can be read and has at least one row."""
    path = (processed or data.PROCESSED) / "model_table.csv"
    try:
        table = data.read_csv(path, usecols=["ticker"])
    except (OSError, ValueError):
        return False
    return table is not None and len(table) > 0
