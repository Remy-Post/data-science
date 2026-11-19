"""Thread-safe caches for the v1 payloads: a request is served what is kept and never waits for a rebuild.

`Cached` keeps one value. Once it is past its `ttl` the next `get()` checks whether the value is still good
and, if it is not, serves it all the same while ONE rebuild runs in a background thread. Only a cache with no
value at all (the first build) makes its caller wait, and then every caller waits for that one build.
A value is still good while all of these hold:
  * `invalidate()` has not been called since it was built (a finished job may have changed the files);
  * its `key` (a cheap fingerprint of the inputs) is what it was when the value was built;
  * it is younger than `max_age` (a catch-all for inputs the fingerprint cannot see); without `key` the
    limit is `ttl` itself, as for the V0 snapshot cache;
  * none of its `deps` (the caches it is built from) has been rebuilt since, so a payload made from another
    payload is never left behind it.
A good value past `ttl` is only re-checked, and `refresh` (optional) re-stamps it ("checked now"), as for the
surface, whose `key` covers every input. A rebuild that fails keeps the last good value and is retried after
RETRY seconds; with no value the error is raised, and repeated for RETRY seconds.

`CachedByKey` is one `Cached` per key that never serves a value that is not good (`serve_stale=False`): a
request rebuilds it itself, and only requests for the same key wait for that build.

The lock that guards a cache's fields is never held while building; `build_lock` is, and a request takes it
only when it has nothing to serve. Threads are daemon threads: they never keep the process from exiting.
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Callable, Generic, Hashable, Sequence, TypeVar

T = TypeVar("T")
log = logging.getLogger(__name__)
RETRY = 5.0         # after a failed rebuild, wait this long before trying again
MAX_AGE = 300.0     # no payload is older than this, whatever its fingerprint says


class _Clock:
    """Seconds that never run backwards and keep running while the machine sleeps.

    `time.monotonic()` stops during sleep on macOS (and on Linux), so a payload built before the Mac slept for
    hours would look a few seconds old when it woke. The wall clock does not stop but can be set back. Each
    reading therefore advances this clock by the larger of the two clocks' steps, and never by less than zero."""

    def __init__(self) -> None:
        self.mono, self.wall, self.t = time.monotonic(), time.time(), 0.0
        self.lock = threading.Lock()

    def __call__(self) -> float:
        with self.lock:
            mono, wall = time.monotonic(), time.time()
            self.t += max(mono - self.mono, wall - self.wall, 0.0)
            self.mono, self.wall = mono, wall
            return self.t


clock = _Clock()    # every age and timeout below is measured on this clock (tests replace it)


class Fingerprint:
    """`compute()` kept for `ttl` seconds, shared by every cache that uses it as its `key`.

    A caller recomputes it only when it is older than `ttl` and nobody else is doing so; once `track()` has been
    called (the ticker, which `refresh()`es it every tick, runs) a request never recomputes it, so no request ever
    waits for the `git` call behind it."""

    def __init__(self, compute: Callable[[], Hashable], ttl: float = 30.0) -> None:
        self.compute, self.ttl = compute, ttl
        self.value: Hashable | None = None
        self.at = 0.0
        self.tracked = False
        self.lock = threading.Lock()

    def track(self, on: bool = True) -> None:
        self.tracked = on

    def refresh(self) -> Hashable:
        with self.lock:
            self.value, self.at = self.compute(), clock()
            return self.value

    def __call__(self) -> Hashable:
        value = self.value
        if value is not None and (self.tracked or clock() - self.at <= self.ttl):
            return value
        if not self.lock.acquire(blocking=value is None):
            return value                                # someone else is recomputing it: use the old one meanwhile
        try:
            if self.value is None or (not self.tracked and clock() - self.at > self.ttl):
                self.value, self.at = self.compute(), clock()
            return self.value
        finally:
            self.lock.release()


class Cached(Generic[T]):
    """One payload; see the module docstring for when it is rebuilt and who waits."""

    def __init__(self, build: Callable[[], T], ttl: float = 30.0, key: Callable[[], Hashable] | None = None,
                 refresh: Callable[[T], T] | None = None, max_age: float | None = None,
                 deps: Sequence["Cached"] = (), serve_stale: bool = True, name: str = "") -> None:
        self.build, self.ttl, self.key, self.refresh = build, ttl, key, refresh
        self.max_age, self.deps, self.serve_stale, self.name = max_age, tuple(deps), serve_stale, name or "payload"
        self.value: T | None = None
        self.gen = 0                    # counts builds (not re-stamps); a dependent compares it with the one it was built from
        self.fingerprint: Hashable | None = None    # `key()` as it was before the build that made `value`
        self.dep_gens: tuple[int, ...] = ()
        self.built = 0.0                # when that build started (on `clock`): the age of the value
        self.at = 0.0                   # when the value was last found good
        self.epoch = 0                  # counts invalidate() calls
        self.stale = False
        self.error: Exception | None = None
        self.error_at = 0.0
        self.retry_at = 0.0
        self.lock = threading.Lock()            # the fields above; never held while building
        self.build_lock = threading.Lock()      # held while building: one build at a time
        self.worker: threading.Thread | None = None

    # ------------------------------------------------------------------ public
    def invalidate(self) -> None:
        """Mark the kept value stale. It is still served (nobody waits for a finished job) and is rebuilt behind the request."""
        with self.lock:
            self.epoch += 1
            self.stale, self.error, self.retry_at = True, None, 0.0

    def get(self) -> T:
        value = self.value
        if value is not None and not self.stale and clock() - self.at <= self.ttl:
            return value
        return self._check(wait=not self.serve_stale)

    def refresh_now(self) -> T:
        """What the ticker calls: if the value is due, rebuild it here, in the calling thread."""
        return self._check(wait=True)

    def wait_idle(self, timeout: float | None = None) -> None:
        """Block until the background rebuild that is running, if any, has finished (tests, shutdown)."""
        worker = self.worker
        if worker is not None:
            worker.join(timeout)

    # ------------------------------------------------------------------ the check
    def _fingerprint(self) -> Hashable | None:
        if self.key is None:
            return None
        try:
            return self.key()
        except Exception:       # noqa: BLE001 - inputs that cannot be fingerprinted are taken as unchanged; max_age still applies
            log.exception("v1 fingerprint for %s failed", self.name)
            return self.fingerprint

    def _good(self, fingerprint: Hashable | None, now: float) -> bool:
        if self.stale:
            return False
        if self.key is not None and fingerprint != self.fingerprint:
            return False
        limit = self.max_age if self.key is not None else self.ttl
        if limit is not None and now - self.built > limit:
            return False
        return tuple(d.gen for d in self.deps) == self.dep_gens

    def _check(self, wait: bool) -> T:
        fingerprint = self._fingerprint()               # outside the lock: it may read files
        now = clock()
        with self.lock:
            value = self.value
            if value is None:
                if self.error is not None and now - self.error_at < RETRY:
                    raise self.error
                keep = False
            elif self._good(fingerprint, now):
                self.at, gen, keep = now, self.gen, True
            elif now < self.retry_at:
                return value                            # a failed rebuild is retried after RETRY, not on every request
            elif not wait:
                self._spawn()
                return value
            else:
                keep = False
        if keep:
            return self._restamp(value, gen) if self.refresh else value
        return self._rebuild()

    def _restamp(self, value: T, gen: int) -> T:
        try:
            fresh = self.refresh(value)                 # outside the lock: it may render a large payload
        except Exception:       # noqa: BLE001
            log.exception("v1 re-stamp of %s failed", self.name)
            return value
        with self.lock:
            if self.gen == gen:                         # not if a rebuild replaced the value meanwhile
                self.value = fresh
                return fresh
            return self.value

    # ------------------------------------------------------------------ the build
    def _spawn(self) -> None:
        """Start the background rebuild unless one is running. Called with `self.lock` held."""
        if self.worker is None or not self.worker.is_alive():
            self.worker = threading.Thread(target=self._background, name=f"v1-{self.name}", daemon=True)
            self.worker.start()

    def _background(self) -> None:
        try:
            self._rebuild()
        except Exception:       # noqa: BLE001 - logged by _rebuild; the kept value keeps being served
            pass

    def _rebuild(self) -> T:
        seen = self.gen
        with self.build_lock:
            with self.lock:
                now = clock()
                if self.gen != seen:                    # another thread finished a build while this one waited
                    return self.value
                if self.error is not None and now - self.error_at < RETRY:     # set only when there is nothing to serve
                    raise self.error
                if self.value is not None and now < self.retry_at:
                    return self.value
                epoch = self.epoch
            started = clock()
            fingerprint = self._fingerprint()           # taken before the build: an input that changes during it is seen next time
            dep_gens = tuple(d.gen for d in self.deps)
            try:
                value = self.build()
            except Exception as e:      # noqa: BLE001 - keep serving the last good payload whatever failed
                log.exception("v1 rebuild of %s failed", self.name)
                with self.lock:
                    now = clock()
                    kept = self.value
                    too_old = (not self.serve_stale and self.max_age is not None and now - self.built > self.max_age)
                    if kept is None or too_old:         # nothing to serve, or what is kept is too old to be served
                        self.error, self.error_at = e, now
                        raise
                    self.retry_at = now + RETRY
                    return kept
            with self.lock:
                self.value, self.fingerprint, self.dep_gens = value, fingerprint, dep_gens
                self.gen += 1
                self.built = self.at = started
                self.stale = self.epoch != epoch        # invalidated while building: the value may predate the change
                self.error, self.retry_at = None, 0.0
            log.debug("v1 built %s in %.2f s", self.name, clock() - started)
            return value


class CachedByKey(Generic[T]):
    """One `Cached` per key (a ticker), at most `limit` of them. `options` go to every `Cached`; by default a
    value that is not good is rebuilt in the request rather than served."""

    def __init__(self, build: Callable[[str], T], ttl: float = 30.0, limit: int = 256, name: str = "",
                 **options) -> None:
        self.build, self.ttl, self.limit, self.name = build, ttl, limit, name or "item"
        self.options = {"serve_stale": False, **options}
        self.items: dict[str, Cached[T]] = {}
        self.lock = threading.Lock()

    def invalidate(self) -> None:
        with self.lock:
            items = list(self.items.values())
        for item in items:
            item.invalidate()

    def get(self, key: str) -> T:
        with self.lock:
            item = self.items.get(key)
            if item is None:
                if len(self.items) >= self.limit:
                    self.items.pop(next(iter(self.items)))
                item = self.items[key] = Cached(lambda k=key: self.build(k), self.ttl, name=f"{self.name}:{key}",
                                                **self.options)
        return item.get()
