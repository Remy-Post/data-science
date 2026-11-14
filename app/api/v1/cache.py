"""Small thread-safe caches for the v1 payloads (same behaviour as the V0 snapshot cache)."""
from __future__ import annotations

import logging
import threading
import time
from typing import Callable, Generic, Hashable, TypeVar

T = TypeVar("T")
log = logging.getLogger(__name__)
RETRY = 5.0     # after a failed rebuild, wait this long before trying again


class Cached(Generic[T]):
    """A value rebuilt at most every `ttl` seconds.

    A rebuild that fails serves the last good value (and is retried after RETRY seconds); with no
    good value yet the error is raised and repeated for RETRY seconds instead of rebuilding on every
    request. `key` (optional) is a cheap fingerprint of the inputs: while it is unchanged a stale
    value is kept without rebuilding (used for the surface, whose build reads every snapshot file);
    `refresh` (optional) then re-stamps the kept value ("checked now") so it is not served as older
    than it is.
    """

    def __init__(self, build: Callable[[], T], ttl: float = 30.0, key: Callable[[], Hashable] | None = None,
                 refresh: Callable[[T], T] | None = None) -> None:
        self.build, self.ttl, self.key, self.refresh = build, ttl, key, refresh
        self.value: T | None = None
        self.at = 0.0
        self.fingerprint: Hashable | None = None
        self.error: Exception | None = None
        self.error_at = 0.0
        self.lock = threading.Lock()

    def invalidate(self) -> None:
        with self.lock:
            self.at, self.error, self.fingerprint = 0.0, None, None

    def get(self) -> T:
        with self.lock:
            now = time.monotonic()
            if self.value is not None and now - self.at <= self.ttl:
                return self.value
            if self.value is None and self.error is not None and now - self.error_at < RETRY:
                raise self.error
            try:
                fingerprint = self.key() if self.key else None
                if self.value is not None and self.key and fingerprint == self.fingerprint:
                    if self.refresh:
                        self.value = self.refresh(self.value)
                    self.at = time.monotonic()
                    return self.value
                value = self.build()
            except Exception as e:      # noqa: BLE001 - serve the last good payload whatever failed
                log.exception("v1 rebuild failed")
                if self.value is None:
                    self.error, self.error_at = e, time.monotonic()
                    raise
                self.at = time.monotonic() - self.ttl + RETRY
                return self.value
            self.value, self.error, self.fingerprint = value, None, fingerprint
            self.at = time.monotonic()
            return self.value


class CachedByKey(Generic[T]):
    """One `Cached` per key (a ticker), at most `limit` of them."""

    def __init__(self, build: Callable[[str], T], ttl: float = 30.0, limit: int = 256) -> None:
        self.build, self.ttl, self.limit = build, ttl, limit
        self.items: dict[str, Cached[T]] = {}
        self.lock = threading.Lock()

    def invalidate(self) -> None:
        with self.lock:
            self.items.clear()

    def get(self, key: str) -> T:
        with self.lock:
            if key not in self.items:
                if len(self.items) >= self.limit:
                    self.items.pop(next(iter(self.items)))
                self.items[key] = Cached(lambda k=key: self.build(k), self.ttl)
            item = self.items[key]
        return item.get()
