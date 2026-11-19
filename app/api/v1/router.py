"""The read-only API v1 router (mounted at /api/v1 by app.api.server).

Every payload is assembled from committed files, cached for 30 s and, if a rebuild fails, the last
good payload is served (as for /api/snapshot). Nothing writes to the repository. `{ticker}` is
checked against the universe (404 otherwise) and is only ever used as a dictionary key.
"""
from __future__ import annotations

from typing import Callable, NamedTuple

from fastapi import APIRouter, HTTPException, Response

from . import companies, live, sources, surface, tables
from .cache import Cached, CachedByKey
from .models import (CompaniesPayload, CompanyPayload, ErrorBody, EventsPayload, HealthPayload, LivePayload,
                     Meta, SurfacePayload, ValidationPayload)

TTL = 30.0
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


class V1:
    """The caches behind the router; `invalidate()` drops them all (a finished job may change the files)."""

    def __init__(self, ttl: float = TTL) -> None:
        self.events = Cached(sources.event_table, ttl)
        self.live = Cached(lambda: render(live.build_live()), ttl)
        self.surface = Cached(lambda: render(surface.build_surface()), SURFACE_TTL, key=surface.fingerprint,
                              refresh=restamp)
        self.shared = Cached(companies.Shared, ttl)
        self.meta = Cached(lambda: render(tables.build_meta(self.live.get().model)), ttl)
        self.companies = Cached(lambda: render(companies.build_companies(
            self.live.get().model, events=self.events.get()[0], shared=self.shared.get())), ttl)
        self.company = CachedByKey(self._company, ttl)
        self.events_payload = Cached(lambda: render(tables.build_events(*self.events.get())), ttl)
        self.validation = Cached(lambda: render(tables.build_validation(events=self.events.get()[0])), ttl)
        self.health = Cached(lambda: render(tables.build_health()), ttl)
        self.tickers = Cached(lambda: frozenset(sources.universe()["ticker"]), ttl)

    def _company(self, ticker: str) -> Rendered:
        return render(companies.build_company(ticker, self.live.get().model, self.surface.get().model,
                                              self.events.get()[0], shared=self.shared.get()))

    def invalidate(self) -> None:
        for c in (self.events, self.live, self.surface, self.meta, self.companies, self.company,
                  self.events_payload, self.validation, self.health, self.tickers, self.shared):
            c.invalidate()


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

    @router.get("/surface", response_model=SurfacePayload, operation_id="getSurface", responses=UNAVAILABLE, summary="Implied-move grid, tickers x sessions")
    def get_surface():
        return serve(v1.surface.get)

    @router.get("/health", response_model=HealthPayload, operation_id="getHealth", responses=UNAVAILABLE, summary="Pipeline freshness and coverage")
    def get_health():
        return serve(v1.health.get)

    return router
