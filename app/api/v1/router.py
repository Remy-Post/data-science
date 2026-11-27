"""The read-only API v1 router (mounted at /api/v1 by app.api.server).

Every payload is assembled from committed files and kept in memory (`cache`). A request is served what is kept
and never waits for a rebuild: only the very first build of a payload, or of a company page that is no longer
good, makes its caller wait. `V1.start` runs one daemon thread that builds every payload once at start and then
wakes every TTL seconds. A payload is rebuilt only when the repository's HEAD commit or the New York date has
changed (`repo_state`; `deploy/sync.sh` hard-resets the mirror on new data, and "today", the live window and the
due / overdue judgements move with the clock), when a payload it is built from has been rebuilt, or when it is
MAX_AGE old. The surface keeps its own file fingerprint and is re-stamped, not rebuilt, while that is unchanged.
A company page is not kept warm: it is rebuilt in the request once it is MAX_AGE old or no longer built from
the current inputs. If a rebuild fails, the last good payload is served (as for /api/snapshot); a company page
older than MAX_AGE is not (503). Nothing writes to the repository. `{ticker}` is checked against the universe
(404 otherwise) and is only ever used as a dictionary key.
"""
from __future__ import annotations

import logging
import threading
import time
from datetime import datetime
from typing import Callable, NamedTuple

from fastapi import APIRouter, HTTPException, Response

from .. import data
from . import companies, live, sources, surface, tables
from .cache import MAX_AGE, Cached, CachedByKey, Fingerprint
from .models import (CompaniesPayload, CompanyPayload, ErrorBody, EventsPayload, HealthPayload, LivePayload,
                     Meta, ReportPayload, SurfacePayload, ValidationPayload)

log = logging.getLogger(__name__)
TTL = 30.0              # how often the ticker wakes, and how long a request trusts what a cache last found
SURFACE_TTL = 30.0      # the surface is rebuilt only when `surface.fingerprint()` changed


class Rendered(NamedTuple):
    model: object
    body: bytes


def render(model) -> Rendered:
    return Rendered(model, model.model_dump_json().encode())


def restamp(rendered: Rendered) -> Rendered:
    """The same payload, marked as checked now (its inputs have not changed)."""
    return render(rendered.model.model_copy(update={"generated_at_utc": sources.now_utc_str()}))


UNAVAILABLE = {503: {"model": ErrorBody, "description": "The data could not be read and no earlier payload is cached."}}


def repo_state() -> tuple[str, str]:
    """(the repository's HEAD commit, today's New York date): what a payload depends on that can be read cheaply.
    A new commit means new data; a new day moves "today", the live window and every due / overdue judgement."""
    return data.git("rev-parse", "HEAD"), datetime.now(data.ET).date().isoformat()


class V1:
    """The caches behind the router, and the thread that keeps them warm.

    `invalidate()` marks them all stale (a finished job may change the files): they are still served and are
    rebuilt behind the request. `start()` begins the warm-up and the ticker; `create_app(warm=False)` and a test
    that never calls it leave every payload to be built on first use."""

    def __init__(self, ttl: float = TTL, max_age: float = MAX_AGE) -> None:
        self.ttl = ttl
        self.fingerprint = Fingerprint(repo_state, ttl)

        def kept(build, name, deps=()):
            return Cached(build, ttl, key=self.fingerprint, max_age=max_age, deps=deps, name=name)

        self.events = kept(sources.event_table, "events")
        self.live = kept(lambda: render(live.build_live()), "live")
        self.surface = Cached(lambda: render(surface.build_surface()), SURFACE_TTL, key=surface.fingerprint,
                              refresh=restamp, name="surface")
        self.shared = kept(companies.Shared, "shared")
        self.meta = kept(lambda: render(tables.build_meta(self.live.get().model)), "meta", deps=(self.live,))
        self.companies = kept(lambda: render(companies.build_companies(
            self.live.get().model, events=self.events.get()[0], shared=self.shared.get())), "companies",
            deps=(self.live, self.events, self.shared))
        self.company = CachedByKey(self._company, ttl, name="company", key=self.fingerprint, max_age=max_age,
                                   deps=(self.live, self.surface, self.events, self.shared))
        self.events_payload = kept(lambda: render(tables.build_events(*self.events.get())), "events_payload",
                                   deps=(self.events,))
        self.validation = kept(lambda: render(tables.build_validation(events=self.events.get()[0])), "validation",
                               deps=(self.events,))
        self.health = kept(lambda: render(tables.build_health()), "health")
        self.report = kept(lambda: render(tables.build_report(events=self.events.get()[0])), "report",
                           deps=(self.events,))
        self.tickers = kept(lambda: frozenset(sources.universe()["ticker"]), "tickers")
        self.warmed = threading.Event()         # set once the first round has finished
        self.thread: threading.Thread | None = None
        self.stopping = False
        self.wake = threading.Event()
        self.guard = threading.Lock()

    def _company(self, ticker: str) -> Rendered:
        return render(companies.build_company(ticker, self.live.get().model, self.surface.get().model,
                                              self.events.get()[0], shared=self.shared.get()))

    def caches(self) -> list[Cached]:
        """Every kept payload, what others are built from first and the slow surface last."""
        return [self.events, self.shared, self.tickers, self.live, self.meta, self.companies, self.events_payload,
                self.validation, self.report, self.health, self.surface]

    def invalidate(self) -> None:
        for c in (*self.caches(), self.company):
            c.invalidate()
        self.wake.set()                         # the ticker rebuilds them at once instead of the next visitor

    # ------------------------------------------------------------------ warm-up and ticker
    def tick(self) -> int:
        """One round: read the fingerprint afresh, then rebuild every payload that is due, here, in this thread.
        Returns how many could not be rebuilt (each is logged by its cache; the others still run)."""
        try:
            self.fingerprint.refresh()
        except Exception:       # noqa: BLE001
            log.exception("v1 fingerprint could not be read")
        failed = 0
        for cache in self.caches():
            try:
                cache.refresh_now()
            except Exception:       # noqa: BLE001
                failed += 1
        return failed

    def start(self) -> None:
        """Build every payload once, then keep them fresh, in one daemon thread. Does not wait; calling it again is a no-op."""
        with self.guard:
            if self.thread is not None and self.thread.is_alive():
                return
            self.stopping = False
            self.fingerprint.track()            # from now on the ticker, not a request, reads the commit
            self.thread = threading.Thread(target=self._run, name="v1-ticker", daemon=True)
            self.thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        self.stopping = True
        self.wake.set()
        thread = self.thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout)
        self.fingerprint.track(False)

    def _run(self) -> None:
        started = time.monotonic()
        failed = self.tick()
        self.warmed.set()
        log.info("v1 warm-up: %d payloads in %.1f s, %d failed", len(self.caches()), time.monotonic() - started, failed)
        while not self.stopping:
            self.wake.wait(self.ttl)
            self.wake.clear()
            if not self.stopping:
                self.tick()


def create_router(v1: V1 | None = None) -> APIRouter:
    v1 = v1 or V1()
    router = APIRouter()

    def serve(get: Callable[[], Rendered]) -> Response:
        try:
            return Response(get().body, media_type="application/json")
        except HTTPException:
            raise
        except Exception:       # noqa: BLE001 - details are in the server log, not in the response
            raise HTTPException(503, "data temporarily unavailable") from None

    @router.get("/meta", response_model=Meta, operation_id="getMeta", responses=UNAVAILABLE,
                summary="Build time, commit, live-test progress, predictor names")
    def get_meta():
        return serve(v1.meta.get)

    @router.get("/live", response_model=LivePayload, operation_id="getLive", responses=UNAVAILABLE,
                summary="Locked reports with outcomes, like-for-like scoreboard, running error, upcoming calendar")
    def get_live():
        return serve(v1.live.get)

    @router.get("/companies", response_model=CompaniesPayload, operation_id="getCompanies", responses=UNAVAILABLE, summary="The universe")
    def get_companies():
        return serve(v1.companies.get)

    @router.get("/companies/{ticker}", response_model=CompanyPayload, operation_id="getCompany",
                summary="One company: past events, price paths, live predictions, implied-move history",
                responses={404: {"model": ErrorBody, "description": "Ticker is not in the universe."}, **UNAVAILABLE})
    def get_company(ticker: str):
        ticker = ticker.upper()
        try:
            known = v1.tickers.get()
        except Exception:       # noqa: BLE001
            raise HTTPException(503, "data temporarily unavailable") from None
        if ticker not in known:
            raise HTTPException(404, "no such company")
        return serve(lambda: v1.company.get(ticker))

    @router.get("/events", response_model=EventsPayload, operation_id="getEvents", responses=UNAVAILABLE, summary="Every earnings event, columnar")
    def get_events():
        return serve(v1.events_payload.get)

    @router.get("/validation", response_model=ValidationPayload, operation_id="getValidation", responses=UNAVAILABLE,
                summary="Validation-split tables (the test set is never read)")
    def get_validation():
        return serve(v1.validation.get)

    @router.get("/report", response_model=ReportPayload, operation_id="getReport", responses=UNAVAILABLE,
                summary="The final report: validation and the one final test run, grid, k-means, feature sets")
    def get_report():
        return serve(v1.report.get)

    @router.get("/surface", response_model=SurfacePayload, operation_id="getSurface", responses=UNAVAILABLE, summary="Implied-move grid, tickers x sessions")
    def get_surface():
        return serve(v1.surface.get)

    @router.get("/health", response_model=HealthPayload, operation_id="getHealth", responses=UNAVAILABLE, summary="Pipeline freshness and coverage")
    def get_health():
        return serve(v1.health.get)

    return router
