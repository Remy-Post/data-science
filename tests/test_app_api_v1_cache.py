"""API v1 caches (app/api/v1/cache.py) and the warm-up / refresh thread (`V1` in router.py).

The rules under test: a request is served the kept value without waiting while ONE rebuild runs behind it; only a
cache with no value makes its caller wait; a failed rebuild keeps the last value; a changed fingerprint, an
invalidate, a rebuilt input or the maximum age each trigger a rebuild; a company payload that is no longer good is
rebuilt in the request; the warm-up and the ticker can be turned off; no thread outlives its test.

A build the test controls (`Build`) is held with an Event and released with another: nothing here sleeps to wait
for a rebuild, and the clock is a fake one, so the tests are fast and deterministic. The cache logic needs only the
standard library; the tests of `V1` and `create_app` need FastAPI and pydantic and are skipped without them.
"""
from __future__ import annotations

import collections
import importlib.util
import subprocess
import sys
import threading
import types
from pathlib import Path

import pytest

from app.api.v1 import cache

ROOT = Path(__file__).resolve().parents[1]
HAVE_WEB = all(importlib.util.find_spec(m) for m in ("pydantic", "fastapi", "httpx"))
web = pytest.mark.skipif(not HAVE_WEB, reason="fastapi/pydantic/httpx not installed (CI installs requirements.txt only)")


# ======================================================================== helpers
class Clock:
    """A clock the test moves by hand; it replaces `cache.clock`."""

    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(cache, "clock", c)
    return c


@pytest.fixture(autouse=True)
def no_thread_outlives_the_test():
    yield
    leftovers = [t for t in threading.enumerate() if t.name.startswith("v1-")]
    for t in leftovers:
        t.join(5)
    assert not [t.name for t in leftovers if t.is_alive()]


class Build:
    """A build function the test controls: it counts its calls, can be held until a gate is opened, and can fail.
    It returns its call number."""

    def __init__(self) -> None:
        self.calls = self.active = self.max_active = 0
        self.fail = False
        self.gate: threading.Event | None = None
        self.started = threading.Event()        # set whenever a call has begun
        self.lock = threading.Lock()

    def hold(self) -> threading.Event:
        """From now on every call waits until the returned gate is set."""
        self.started.clear()
        self.gate = threading.Event()
        return self.gate

    def __call__(self):
        with self.lock:
            self.calls += 1
            number = self.calls
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            gate = self.gate
        self.started.set()
        try:
            if gate is not None and not gate.wait(10):
                raise AssertionError("the test never opened the gate")
            if self.fail:
                raise RuntimeError("boom")
            return number
        finally:
            with self.lock:
                self.active -= 1


def answered(fn, timeout: float = 3.0):
    """fn()'s result, failing the test if the call does not return (it is waiting for a rebuild)."""
    out: list = []
    t = threading.Thread(target=lambda: out.append(fn()), daemon=True, name="caller")
    t.start()
    t.join(timeout)
    assert not t.is_alive(), "the call waited for a rebuild"
    return out[0]


def together(fn, n: int, timeout: float = 5.0) -> list:
    """Run fn() in n threads that start at the same moment; return the n results."""
    barrier, out = threading.Barrier(n), []

    def run():
        barrier.wait()
        out.append(fn())

    threads = [threading.Thread(target=run, daemon=True, name="caller") for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout)
    assert not any(t.is_alive() for t in threads), "a call did not return"
    return out


# ======================================================================== 1. serving a kept value
def test_a_value_past_its_ttl_is_served_at_once_while_a_slow_rebuild_runs(clock):
    build = Build()
    c = cache.Cached(build, ttl=30.0)
    assert c.get() == 1                                  # nothing kept yet: the first build is waited for
    clock.advance(31)
    gate = build.hold()
    assert answered(c.get) == 1                          # past its ttl: the kept value, not a wait
    assert build.started.wait(5)                         # ... and the rebuild has begun, behind the request
    assert answered(c.get) == 1                          # still held, still served
    gate.set()
    c.wait_idle(5)
    assert c.get() == 2 and build.calls == 2


def test_concurrent_callers_start_one_rebuild_and_none_of_them_waits(clock):
    build = Build()
    c = cache.Cached(build, ttl=30.0)
    c.get()
    clock.advance(31)
    gate = build.hold()
    assert together(c.get, 8) == [1] * 8                 # eight callers at once, all served the kept value
    assert build.started.wait(5)
    gate.set()
    c.wait_idle(5)
    assert build.calls == 2 and build.max_active == 1    # one rebuild, never two at a time


def test_concurrent_first_callers_wait_for_the_one_first_build(clock):
    build = Build()
    gate = build.hold()
    c = cache.Cached(build, ttl=30.0)
    out: list = []
    threads = [threading.Thread(target=lambda: out.append(c.get()), daemon=True, name="caller") for _ in range(6)]
    for t in threads:
        t.start()
    assert build.started.wait(5)
    gate.set()
    for t in threads:
        t.join(5)
    assert out == [1] * 6 and build.calls == 1           # nothing to serve: they waited, and the build ran once


def test_a_failed_rebuild_keeps_the_last_good_value_and_is_retried_after_retry(clock):
    build = Build()
    c = cache.Cached(build, ttl=30.0)
    assert c.get() == 1
    build.fail = True
    clock.advance(31)
    assert c.get() == 1                                  # served; the rebuild behind it fails
    c.wait_idle(5)
    assert build.calls == 2
    for _ in range(3):
        assert c.get() == 1                              # not tried again on every request
    c.wait_idle(5)
    assert build.calls == 2
    build.fail = False
    clock.advance(cache.RETRY + 1)
    assert c.get() == 1
    c.wait_idle(5)
    assert build.calls == 3 and c.get() == 3


def test_with_no_value_a_failed_build_raises_and_is_repeated_briefly_instead_of_rebuilding_each_request(clock):
    build = Build()
    build.fail = True
    c = cache.Cached(build, ttl=30.0)
    for _ in range(3):
        with pytest.raises(RuntimeError):
            c.get()
    assert build.calls == 1
    clock.advance(cache.RETRY + 1)
    build.fail = False
    assert c.get() == 2


def test_the_threads_the_caches_start_are_daemon_threads(clock):
    build = Build()
    c = cache.Cached(build, ttl=30.0)
    c.get()
    clock.advance(31)
    gate = build.hold()
    c.get()
    assert c.worker is not None and c.worker.daemon       # would otherwise keep pytest and the server from exiting
    gate.set()
    c.wait_idle(5)


# ======================================================================== 2. when a value is rebuilt
def test_a_changed_fingerprint_triggers_a_rebuild_and_an_unchanged_one_does_not(clock):
    state, build = {"fp": "a"}, Build()
    c = cache.Cached(build, ttl=30.0, key=lambda: state["fp"], max_age=300.0)
    assert c.get() == 1
    clock.advance(31)
    assert c.get() == 1
    c.wait_idle(5)
    assert build.calls == 1                              # unchanged inputs: kept, not rebuilt
    state["fp"] = "b"
    clock.advance(31)
    assert c.get() == 1                                  # the old value is served ...
    c.wait_idle(5)
    assert build.calls == 2 and c.get() == 2             # ... and the rebuild behind it is what the next request gets


def test_the_ticker_call_rebuilds_in_its_own_thread_only_when_something_changed(clock):
    state, build = {"fp": "a"}, Build()
    c = cache.Cached(build, ttl=30.0, key=lambda: state["fp"], max_age=300.0)
    assert c.refresh_now() == 1                          # nothing yet: built
    assert c.refresh_now() == 1 and build.calls == 1     # unchanged: nothing to do
    state["fp"] = "b"
    assert c.refresh_now() == 2 and build.calls == 2     # changed: rebuilt here, not in a background thread
    assert c.worker is None


def test_the_maximum_age_triggers_a_rebuild_even_when_the_fingerprint_has_not_changed(clock):
    build = Build()
    c = cache.Cached(build, ttl=30.0, key=lambda: "same", max_age=300.0)
    c.get()
    for _ in range(9):                                   # 279 s: still young enough, only checked
        clock.advance(31)
        c.get()
    c.wait_idle(5)
    assert build.calls == 1
    clock.advance(31)                                    # 310 s
    assert c.get() == 1
    c.wait_idle(5)
    assert build.calls == 2 and c.get() == 2


def test_a_value_with_a_complete_fingerprint_is_restamped_never_rebuilt_by_age(clock):
    build, state = Build(), {"stamps": 0}

    def stamp(value):
        state["stamps"] += 1
        return value

    c = cache.Cached(build, ttl=30.0, key=lambda: "same", refresh=stamp)       # the surface: no max_age
    c.get()
    for _ in range(50):                                  # 25 minutes of checks
        clock.advance(31)
        assert c.get() == 1
    c.wait_idle(5)
    assert build.calls == 1 and state["stamps"] == 50


def test_a_payload_is_rebuilt_when_the_payload_it_is_built_from_was_rebuilt(clock):
    first, second = Build(), Build()
    a = cache.Cached(first, ttl=30.0, key=lambda: "k", max_age=300.0)
    b = cache.Cached(lambda: (a.get(), second()), ttl=30.0, key=lambda: "k", max_age=300.0, deps=(a,))
    assert b.get() == (1, 1)
    a.invalidate()
    assert a.refresh_now() == 2                          # the input was rebuilt, and b has not been
    clock.advance(31)
    assert b.get() == (1, 1)                             # served as it was ...
    b.wait_idle(5)
    assert b.get() == (2, 2)                             # ... and rebuilt from the new input behind that request


def test_invalidate_keeps_serving_the_old_value_and_rebuilds_behind_the_request(clock):
    build = Build()
    c = cache.Cached(build, ttl=30.0, key=lambda: "k", max_age=300.0)
    c.get()
    c.invalidate()
    gate = build.hold()
    assert answered(c.get) == 1                          # inside the ttl, yet stale: served, not waited for
    assert build.started.wait(5)
    gate.set()
    c.wait_idle(5)
    assert c.get() == 2


def test_an_invalidate_during_a_build_leaves_the_new_value_stale_so_it_is_rebuilt_again(clock):
    box: dict = {}
    calls = []

    def build():
        calls.append(1)
        if len(calls) == 2:
            box["c"].invalidate()                        # a job finished while this build was reading the files
        return len(calls)

    c = box["c"] = cache.Cached(build, ttl=30.0, key=lambda: "k", max_age=300.0)
    c.get()
    c.invalidate()
    c.get()
    c.wait_idle(5)
    assert c.value == 2 and c.stale                      # built, but may predate the change
    c.get()
    c.wait_idle(5)
    assert c.value == 3 and not c.stale


def test_a_fingerprint_that_cannot_be_read_does_not_break_the_value_and_the_maximum_age_still_applies(clock):
    state, build = {"fail": False}, Build()

    def key():
        if state["fail"]:
            raise OSError("cannot stat")
        return "k"

    c = cache.Cached(build, ttl=30.0, key=key, max_age=300.0)
    c.get()
    state["fail"] = True
    clock.advance(31)
    assert c.get() == 1
    c.wait_idle(5)
    assert build.calls == 1                              # unreadable inputs count as unchanged ...
    clock.advance(300)
    assert c.get() == 1
    c.wait_idle(5)
    assert build.calls == 2                              # ... until the maximum age


# ======================================================================== 3. company payloads (one per key)
def test_a_company_payload_older_than_the_maximum_age_is_rebuilt_in_the_request(clock):
    builds: collections.Counter = collections.Counter()

    def build(key):
        builds[key] += 1
        return key, builds[key]

    c = cache.CachedByKey(build, 30.0, key=lambda: "fp", max_age=300.0)
    assert c.get("AAA") == ("AAA", 1)
    clock.advance(250)
    assert c.get("AAA") == ("AAA", 1)                    # younger than the maximum age: kept
    clock.advance(60)
    assert c.get("AAA") == ("AAA", 2)                    # older: rebuilt before the answer, never served as it was
    assert c.get("BBB") == ("BBB", 1)


def test_a_company_payload_built_from_an_older_fingerprint_is_rebuilt_in_the_request(clock):
    state, builds = {"fp": "a"}, collections.Counter()

    def build(key):
        builds[key] += 1
        return builds[key]

    c = cache.CachedByKey(build, 30.0, key=lambda: state["fp"], max_age=300.0)
    assert c.get("AAA") == 1
    state["fp"] = "b"
    clock.advance(31)
    assert c.get("AAA") == 2


def test_a_company_payload_is_rebuilt_when_an_input_it_is_built_from_was_rebuilt(clock):
    build = Build()
    live = cache.Cached(Build(), ttl=30.0, key=lambda: "k", max_age=300.0)
    c = cache.CachedByKey(lambda key: (key, live.get(), build()), 30.0, key=lambda: "k", max_age=300.0, deps=(live,))
    assert c.get("AAA") == ("AAA", 1, 1)
    live.invalidate()
    live.refresh_now()
    clock.advance(31)
    assert c.get("AAA") == ("AAA", 2, 2)


def test_a_company_payload_older_than_the_maximum_age_is_not_served_when_its_rebuild_fails(clock):
    build = Build()
    c = cache.CachedByKey(lambda key: build(), 30.0, key=lambda: "k", max_age=300.0)
    assert c.get("AAA") == 1
    build.fail = True
    clock.advance(310)
    with pytest.raises(RuntimeError):
        c.get("AAA")                                     # the kept page is too old to show
    clock.advance(cache.RETRY + 1)
    build.fail = False
    assert c.get("AAA") == 3


def test_a_young_company_payload_is_served_when_its_rebuild_fails(clock):
    state, build = {"fp": "a"}, Build()
    c = cache.CachedByKey(lambda key: build(), 30.0, key=lambda: state["fp"], max_age=300.0)
    assert c.get("AAA") == 1
    state["fp"] = "b"
    build.fail = True
    clock.advance(31)
    assert c.get("AAA") == 1                             # younger than the maximum age: the last good page


def test_concurrent_requests_for_one_company_build_it_once_and_other_companies_do_not_wait(clock):
    gate, entered, builds = threading.Event(), threading.Event(), collections.Counter()

    def build(key):
        builds[key] += 1
        if key == "AAA":
            entered.set()
            assert gate.wait(10)
        return key

    c = cache.CachedByKey(build, 30.0, key=lambda: "k", max_age=300.0)
    out: list = []
    threads = [threading.Thread(target=lambda: out.append(c.get("AAA")), daemon=True, name="caller") for _ in range(4)]
    for t in threads:
        t.start()
    assert entered.wait(5)
    assert answered(lambda: c.get("BBB")) == "BBB"       # another company is not queued behind it
    gate.set()
    for t in threads:
        t.join(5)
    assert out == ["AAA"] * 4 and builds["AAA"] == 1


def test_invalidate_marks_every_company_payload_for_a_rebuild(clock):
    build = Build()
    c = cache.CachedByKey(lambda key: build(), 30.0, key=lambda: "k", max_age=300.0)
    assert c.get("AAA") == 1
    c.invalidate()
    assert c.get("AAA") == 2


# ======================================================================== 4. the clock and the shared fingerprint
def test_the_cache_clock_keeps_running_while_the_machine_sleeps_and_never_runs_backwards(monkeypatch):
    now = {"mono": 100.0, "wall": 5000.0}
    monkeypatch.setattr(cache, "time", types.SimpleNamespace(monotonic=lambda: now["mono"], time=lambda: now["wall"]))
    clock = cache._Clock()
    assert clock() == 0.0
    now["mono"] += 10
    now["wall"] += 10
    assert clock() == 10.0                               # both clocks agree
    now["wall"] += 8 * 3600                              # the Mac sleeps for eight hours: monotonic() stands still
    assert clock() == 10.0 + 8 * 3600                    # a payload built before it would be hours old, not seconds
    now["wall"] -= 3600                                  # the wall clock is set back
    now["mono"] += 5
    assert clock() == 10.0 + 8 * 3600 + 5                # the step is the monotonic one, never backwards



def test_the_fingerprint_is_computed_once_per_ttl_and_a_tracked_one_is_never_computed_by_a_request(clock):
    calls = []
    fp = cache.Fingerprint(lambda: calls.append(1) or len(calls), ttl=30.0)
    assert fp() == 1 and fp() == 1 and len(calls) == 1
    clock.advance(31)
    assert fp() == 2                                     # an untracked one is recomputed by the first caller after the ttl
    fp.track()
    clock.advance(1000)
    assert fp() == 2 and len(calls) == 2                 # a tracked one is the ticker's to refresh
    assert fp.refresh() == 3 and fp() == 3


def test_a_caller_does_not_wait_for_a_fingerprint_that_another_caller_is_computing(clock):
    gate, entered = threading.Event(), threading.Event()
    state = {"n": 0}

    def compute():
        state["n"] += 1
        if state["n"] == 2:
            entered.set()
            assert gate.wait(10)
        return state["n"]

    fp = cache.Fingerprint(compute, ttl=30.0)
    assert fp() == 1
    clock.advance(31)
    slow = threading.Thread(target=fp, daemon=True, name="caller")
    slow.start()
    assert entered.wait(5)
    assert answered(fp) == 1                             # the old value, not a wait behind the one computing
    gate.set()
    slow.join(5)
    assert fp() == 2


# ======================================================================== 5. V1: warm-up and ticker, on fake builders
@pytest.fixture
def fake_v1(monkeypatch, clock):
    """A `V1` whose builders are counted fakes, with the repository state and the surface fingerprint set by hand."""
    pytest.importorskip("pydantic")
    pytest.importorskip("fastapi")
    from app.api.v1 import router

    counts: collections.Counter = collections.Counter()
    state = {"repo": ("commit-1", "2026-11-18"), "surface": "grid-1"}
    live_rebuilt = threading.Event()

    class Doc:
        """Stands for a payload model: renders, re-stamps."""

        def __init__(self, name, stamp="built"):
            self.name, self.generated_at_utc = name, stamp

        def model_dump_json(self):
            return f'{{"name": "{self.name}", "generated_at_utc": "{self.generated_at_utc}"}}'

        def model_copy(self, update):
            return Doc(self.name, update["generated_at_utc"])

    def fake(name):
        def build(*args, **kwargs):
            counts[name] += 1
            if name == "live" and counts[name] == 2:
                live_rebuilt.set()
            return Doc(name)
        return build

    monkeypatch.setattr(router, "repo_state", lambda: state["repo"])
    monkeypatch.setattr(router.surface, "fingerprint", lambda: state["surface"])
    monkeypatch.setattr(router.sources, "event_table", lambda: (counts.update(events=1) or "table", 0))
    monkeypatch.setattr(router.sources, "universe", lambda: counts.update(tickers=1) or {"ticker": ["AAA", "BBB"]})
    monkeypatch.setattr(router.sources, "now_utc_str", lambda *a: "restamped")
    monkeypatch.setattr(router.companies, "Shared", lambda: counts.update(shared=1) or "shared")
    monkeypatch.setattr(router.companies, "build_companies", fake("companies"))
    monkeypatch.setattr(router.companies, "build_company", fake("company"))
    monkeypatch.setattr(router.live, "build_live", fake("live"))
    monkeypatch.setattr(router.surface, "build_surface", fake("surface"))
    monkeypatch.setattr(router.tables, "build_meta", fake("meta"))
    monkeypatch.setattr(router.tables, "build_events", fake("events_payload"))
    monkeypatch.setattr(router.tables, "build_validation", fake("validation"))
    monkeypatch.setattr(router.tables, "build_report", fake("report"))
    monkeypatch.setattr(router.tables, "build_health", fake("health"))
    v1 = router.V1()
    v1.test_state, v1.test_counts, v1.test_live_rebuilt = state, counts, live_rebuilt
    return v1


ALL = {"events", "shared", "tickers", "live", "meta", "companies", "events_payload", "validation", "report", "health",
       "surface"}


@web
def test_the_first_round_builds_every_payload_once_and_later_rounds_only_what_changed(fake_v1, clock):
    v1, counts, state = fake_v1, fake_v1.test_counts, fake_v1.test_state
    assert v1.tick() == 0
    assert {k: counts[k] for k in ALL} == {k: 1 for k in ALL}            # warm-up: each of the eleven payloads, once
    clock.advance(31)
    v1.tick()
    assert {k: counts[k] for k in ALL} == {k: 1 for k in ALL}            # nothing changed: nothing rebuilt
    state["repo"] = ("commit-2", "2026-11-18")                           # new data: deploy/sync.sh reset the mirror
    clock.advance(31)
    v1.tick()
    assert {k: counts[k] for k in ALL if k != "surface"} == {k: 2 for k in ALL if k != "surface"}
    assert counts["surface"] == 1                                         # the surface has its own, complete fingerprint
    state["repo"] = ("commit-2", "2026-11-19")                           # a new New York day
    clock.advance(31)
    v1.tick()
    assert counts["live"] == 3 and counts["meta"] == 3 and counts["health"] == 3
    state["surface"] = "grid-2"
    clock.advance(31)
    v1.tick()
    assert counts["surface"] == 2 and counts["live"] == 3


@web
def test_a_payload_is_rebuilt_at_the_maximum_age_but_the_surface_is_only_restamped(fake_v1, clock):
    v1, counts = fake_v1, fake_v1.test_counts
    v1.tick()
    for _ in range(9):
        clock.advance(31)
        v1.tick()
    assert {k: counts[k] for k in ALL} == {k: 1 for k in ALL}            # 279 s: young enough
    clock.advance(31)
    v1.tick()
    assert {k: counts[k] for k in ALL if k != "surface"} == {k: 2 for k in ALL if k != "surface"}
    assert counts["surface"] == 1
    assert v1.surface.value.model.generated_at_utc == "restamped"        # re-stamped (checked now), not rebuilt
    assert v1.live.value.model.generated_at_utc == "built"               # a payload that depends on the time of day is never re-stamped


@web
def test_a_company_page_is_built_in_the_request_kept_while_good_and_rebuilt_when_an_input_was(fake_v1, clock):
    v1, counts = fake_v1, fake_v1.test_counts
    v1.tick()
    assert v1.company.get("AAA").model.name == "company" and counts["company"] == 1
    v1.company.get("AAA")
    assert counts["company"] == 1                                         # kept
    fake_v1.test_state["repo"] = ("commit-2", "2026-11-18")
    clock.advance(31)
    v1.tick()                                                             # live, events, shared rebuilt
    v1.company.get("AAA")
    assert counts["company"] == 2                                         # so the page is rebuilt from them
    clock.advance(301)
    v1.company.get("AAA")
    assert counts["company"] == 3                                         # and never served past the maximum age


@web
def test_the_ticker_thread_warms_up_then_stops_cleanly_and_is_a_daemon(fake_v1):
    v1, counts = fake_v1, fake_v1.test_counts
    assert v1.thread is None                                              # constructing it starts nothing
    v1.start()
    assert v1.thread.daemon
    assert v1.warmed.wait(10)
    assert {k: counts[k] for k in ALL} == {k: 1 for k in ALL}
    v1.start()                                                            # a second start is a no-op
    v1.stop()
    assert not v1.thread.is_alive()


@web
def test_invalidate_wakes_the_ticker_which_rebuilds_everything_at_once(fake_v1):
    v1, counts = fake_v1, fake_v1.test_counts
    v1.start()
    assert v1.warmed.wait(10)
    v1.invalidate()
    assert fake_v1.test_live_rebuilt.wait(10)                             # without waiting for the next visitor or tick
    v1.stop()
    assert counts["live"] == 2


@web
def test_a_visitor_is_served_the_kept_payload_while_the_ticker_is_off_and_one_rebuild_runs_behind_it(fake_v1, clock):
    v1 = fake_v1
    assert v1.live.get().model.name == "live"                             # the first build, in the request
    v1.test_state["repo"] = ("commit-2", "2026-11-18")
    v1.fingerprint.refresh()
    clock.advance(31)
    assert v1.live.get().model.name == "live"                             # served as it was
    v1.live.wait_idle(5)
    assert v1.test_counts["live"] == 2                                    # one rebuild, behind that request


# ======================================================================== 6. the app: warm-up and ticker can be turned off
@web
def test_the_warm_up_starts_with_the_server_and_create_app_can_turn_it_off(monkeypatch):
    from fastapi.testclient import TestClient
    from app.api.server import create_app
    from app.api.v1 import router

    started, stopped = [], []
    monkeypatch.setattr(router.V1, "start", lambda self: started.append(self))
    monkeypatch.setattr(router.V1, "stop", lambda self, timeout=5.0: stopped.append(self))
    TestClient(create_app(token="x" * 40)).get("/api/health")            # no lifespan, no thread (as every other test)
    assert started == []
    with TestClient(create_app(token="x" * 40, warm=False)) as c:        # the server started, warm-up turned off
        assert c.get("/api/health").status_code == 200
    assert started == [] and len(stopped) == 1
    with TestClient(create_app(token="x" * 40)) as c:                    # the default: the warm-up starts with the server
        assert c.get("/api/health").status_code == 200
    assert len(started) == 1 and len(stopped) == 2


@web
def test_a_v1_that_cannot_start_leaves_the_v0_api_running(monkeypatch):
    from fastapi.testclient import TestClient
    from app.api.server import create_app
    from app.api.v1 import router

    def boom(self):
        raise RuntimeError("no threads")

    monkeypatch.setattr(router.V1, "start", boom)
    with TestClient(create_app(token="x" * 40)) as c:
        assert c.get("/api/health").json()["ok"] is True
        assert c.get("/api/jobs").status_code == 200


@web
def test_importing_the_server_starts_no_thread():
    code = ("import threading\nimport app.api.server as s\nassert s.app is not None\n"
            "print(sorted(t.name for t in threading.enumerate()))\n")
    r = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr[-600:]
    assert r.stdout.strip() == "['MainThread']"


@web
def test_a_kept_payload_is_served_by_the_router_without_calling_any_builder_again(fake_v1, clock):
    from fastapi.testclient import TestClient
    from app.api.v1 import router
    from fastapi import FastAPI

    app = FastAPI()
    app.include_router(router.create_router(fake_v1), prefix="/api/v1")
    c = TestClient(app)
    assert c.get("/api/v1/live").status_code == 200
    assert c.get("/api/v1/live").status_code == 200
    assert fake_v1.test_counts["live"] == 1
    assert c.get("/api/v1/companies/aaa").status_code == 200              # the ticker is checked against the universe, upper-cased
    assert c.get("/api/v1/companies/zzz").status_code == 404
