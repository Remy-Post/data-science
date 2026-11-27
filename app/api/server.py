"""HTTP API for the web app. Reads are public; starting, following or cancelling a job needs the run token.

The app only reads the committed files and runs the fixed jobs of app.api.jobs. It never pre-registers a
prediction: the one job that predicts runs with --dry-run, and none of the others writes one.

Run (from the repository root):
    .venv/bin/python -m uvicorn app.api.server:app --host 127.0.0.1 --port 8765

It listens on localhost only. The public site reaches it through a reverse SSH tunnel to the
Oracle box (deploy/README.md), where Caddy forwards /api/* to it.

Endpoints
  GET  /api/health                  liveness, commit
  GET  /api/snapshot                every section the site shows (app.api.data.snapshot), cached 30 s
  GET  /api/figures/{name}.png      a validation figure from reports/figures
  GET  /api/jobs                    the allowlisted jobs and the recent runs (no output)
  GET  /api/v1/{meta,live,companies,companies/{ticker},events,validation,surface,health}
                                    the read-only v1 payloads (app.api.v1): kept in memory, built at start and
                                    refreshed in the background, so a request does not wait for a rebuild
  POST /api/auth                    204 if the bearer token is right (the site uses it to unlock runs)
  POST /api/jobs/{job}/runs         start a job                                    (token)
  GET  /api/runs/{id}/stream        its output as server-sent events, from line ?start=N (token)
  POST /api/runs/{id}/cancel        stop it                                        (token)

The token is APP_RUN_TOKEN in .env (at least 32 characters; without it runs are disabled). It is
compared in constant time, and an address with 10 wrong tokens in 10 minutes is refused for the rest
of the window. The address is the last (right-most) X-Forwarded-For entry, the one the proxy added.

One job runs at a time: a job counts as running until its process has exited, also after a cancel or a
timeout. Stream events: `line` (id = absolute line number, 1-based), `gap` (data {"lost": n}: n lines
before the first one sent had already been dropped from the 20,000 kept), `end` (the final run record).
A failed rebuild of the snapshot serves the last good one; /api/health caches the commit for 30 s.
"""
from __future__ import annotations

import asyncio
import contextlib
import hmac
import json
import logging
import os
import re
import threading
import time
from collections import defaultdict, deque

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse

from src.config import FIGURES, ROOT

from . import data
from .jobs import JOBS, Runner, public_jobs

# A shorter APP_RUN_TOKEN counts as unset (runs stay disabled) instead of guarding the jobs with a weak secret.
MIN_TOKEN = 32
# Seconds a built snapshot (and the commit hash on /api/health) is reused. A rebuild reads the price, option and
# prediction files and runs git, so this keeps any number of polling viewers to one rebuild per TTL.
SNAPSHOT_TTL = COMMIT_TTL = 30.0
# Wrong-token throttle: an address with FAIL_LIMIT wrong tokens in the last FAIL_WINDOW seconds is refused.
FAIL_WINDOW, FAIL_LIMIT = 600.0, 10
# Memory bounds for the throttle table: pruned once it passes MAX_TRACKED_IPS addresses; a longer key is cut to MAX_KEY.
MAX_TRACKED_IPS, MAX_KEY = 10_000, 64
SNAPSHOT_RETRY = 5.0       # after a failed rebuild with nothing to serve, wait this long before trying again
log = logging.getLogger(__name__)


def load_env(path=ROOT / ".env") -> dict[str, str]:
    """KEY=value lines of .env (no expansion, no inline comments, surrounding quotes removed).

    Process environment variables whose name starts with APP_ override the file; no other process
    variable is read, so the rest of the server's environment never reaches this dict."""
    out: dict[str, str] = {}
    if path.exists():
        for line in path.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip().strip('"').strip("'")
    out.update({k: v for k, v in os.environ.items() if k.startswith("APP_")})
    return out


class Auth:
    """Bearer-token gate for the routes that start, follow or cancel a job (the `need_token` dependency).

    `token` is None when APP_RUN_TOKEN is unset or shorter than MIN_TOKEN; every protected route then
    answers 403. Wrong tokens are counted per client address in `fails` (the monotonic times of the wrong
    attempts still inside FAIL_WINDOW). An address with FAIL_LIMIT of them gets 429, even with the right
    token, until its oldest failure ages out. `lock` guards `fails`: FastAPI runs these sync dependencies
    on a thread pool."""

    def __init__(self, token: str | None) -> None:
        """`token` is the APP_RUN_TOKEN value, or None; one shorter than MIN_TOKEN disables the protected routes."""
        self.token = token if token and len(token) >= MIN_TOKEN else None
        self.fails: dict[str, deque] = defaultdict(deque)
        self.lock = threading.Lock()

    def check(self, request: Request) -> None:
        """Pass for a good bearer token; otherwise raise 403 (runs disabled), 429 (address throttled) or 401.

        The throttle is looked at before the token, so a throttled address is refused without its token
        being compared. Only wrong attempts are recorded (a missing header counts as wrong); a good token
        does not clear an address's record. The comparison takes the same time however much of the token
        matches."""
        if self.token is None:
            raise HTTPException(403, "runs are disabled on this server (no APP_RUN_TOKEN)")
        ip = client_ip(request)
        with self.lock:
            now = time.monotonic()
            if len(self.fails) > MAX_TRACKED_IPS:
                self._prune(now)
            q = self.fails[ip]
            while q and q[0] < now - FAIL_WINDOW:
                q.popleft()
            if not q:
                del self.fails[ip]          # no entry for an address that has no recent failure
            if len(q) >= FAIL_LIMIT:
                raise HTTPException(429, "too many wrong tokens; try again later")
        header = request.headers.get("authorization", "")
        # "Bearer " is 7 characters, and the scheme name is case-insensitive. Compared as bytes because
        # compare_digest raises TypeError on a non-ASCII str, which a client can put in a header.
        given = header[7:] if header.lower().startswith("bearer ") else ""
        if not hmac.compare_digest(given.encode(), self.token.encode()):
            with self.lock:
                self.fails[ip].append(time.monotonic())
            raise HTTPException(401, "wrong or missing token", headers={"WWW-Authenticate": "Bearer"})


    def _prune(self, now: float) -> None:
        """Drop the addresses whose failures have all left the window (run when the table passes MAX_TRACKED_IPS)."""
        for ip in [k for k, q in self.fails.items() if not q or q[-1] < now - FAIL_WINDOW]:
            del self.fails[ip]


def client_ip(request: Request) -> str:
    """The key the wrong-token throttle counts under: the address the proxy saw, else the socket's peer, else "?"."""
    # The proxy appends the address it saw, so the right-most entry is the one to trust; anything to
    # its left is whatever the client sent. The key is capped so a huge header cannot fill memory.
    fwd = request.headers.get("x-forwarded-for", "").rsplit(",", 1)[-1].strip()
    return (fwd or (request.client.host if request.client else "?"))[:MAX_KEY]


class SnapshotCache:
    """The snapshot, rebuilt at most every `ttl` seconds. A rebuild that fails serves the last good
    snapshot (or, with none yet, repeats the error for SNAPSHOT_RETRY seconds instead of rebuilding
    on every request). Requests that arrive during a rebuild wait on the lock and share its result."""

    def __init__(self, ttl: float = SNAPSHOT_TTL, build=None) -> None:
        """`build` returns the snapshot dict (default: data.snapshot); tests pass a stub."""
        self.ttl, self.value, self.at, self.lock = ttl, None, 0.0, threading.Lock()
        self.build = build or data.snapshot
        self.gen = 0                    # bumped by invalidate(); a rebuild that started earlier is stale
        self.error: Exception | None = None
        self.error_at = 0.0

    def invalidate(self) -> None:
        """Make the next get() rebuild, and forget a remembered failure (a job started or ended: files may have changed).

        It does not take the lock, so it never waits for a rebuild in progress; `gen` is how that rebuild finds
        out it started too early (its result is served once, then rebuilt)."""
        self.gen += 1
        self.at = 0.0
        self.error = None

    def get(self) -> dict:
        """The snapshot, rebuilt first when older than `ttl`.

        If the rebuild raises, the previous snapshot is served and the next attempt waits SNAPSHOT_RETRY
        seconds; with no previous snapshot the error is re-raised (and repeated, without rebuilding, for
        SNAPSHOT_RETRY seconds)."""
        with self.lock:
            now = time.monotonic()
            if self.value is not None and now - self.at <= self.ttl:
                return self.value
            if self.value is None and self.error is not None and now - self.error_at < SNAPSHOT_RETRY:
                raise self.error
            gen = self.gen
            try:
                value = self.build()
            except Exception as e:
                log.exception("snapshot rebuild failed")
                if self.value is None:
                    self.error, self.error_at = e, time.monotonic()
                    raise
                self.at = time.monotonic() - self.ttl + SNAPSHOT_RETRY      # retry soon, serve the old one
                return self.value
            self.value, self.error = value, None
            self.at = time.monotonic() if gen == self.gen else 0.0        # invalidated meanwhile: rebuild next time
            return self.value


class TtlValue:
    """A value computed at most every `ttl` seconds (shared by all requests)."""

    def __init__(self, fn, ttl: float) -> None:
        """`fn` takes no arguments; its result is kept for `ttl` seconds."""
        self.fn, self.ttl, self.value, self.at, self.lock = fn, ttl, None, None, threading.Lock()

    def get(self):
        """The value, recomputed under the lock when never computed or older than `ttl`.

        An exception from `fn` propagates and nothing is cached, so the next call tries again."""
        with self.lock:
            if self.at is None or time.monotonic() - self.at > self.ttl:
                self.value, self.at = self.fn(), time.monotonic()
            return self.value


def mount_v1(app: FastAPI):
    """Mount the v1 router at /api/v1 and return its cache holder, or log and return None. The holder's warm-up
    and refresh thread is started by the app's lifespan (`create_app`), never here.

    The import is here, not at module level, and guarded: a broken or missing v1 package (an import error,
    a pydantic problem) leaves /api/snapshot, /api/jobs and the runs endpoints running as before; only
    /api/v1/* is then absent (404)."""
    try:
        from .v1.router import V1, create_router
        v1 = V1()
        app.include_router(create_router(v1), prefix="/api/v1")
        return v1
    except Exception:       # noqa: BLE001 - whatever is wrong with v1 must not take V0 down
        log.exception("API v1 is unavailable; V0 keeps running")
        return None


def create_app(token: str | None = None, runner: Runner | None = None, warm: bool = True) -> FastAPI:
    """The app. `warm` starts the v1 warm-up and refresh thread when the server starts (the ASGI lifespan, so
    an app that is only imported, or a TestClient used without `with`, starts no thread); `warm=False` leaves
    every v1 payload to be built on first use."""
    auth = Auth(token if token is not None else load_env().get("APP_RUN_TOKEN"))
    runner = runner or Runner()
    cache = SnapshotCache()
    runner.listeners.append(lambda run: cache.invalidate())     # a finished job may have changed the files
    commit = TtlValue(lambda: data.git("log", "-1", "--format=%h"), COMMIT_TTL)

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI):
        if warm and v1 is not None:
            try:
                v1.start()                  # returns at once: the payloads are built in a daemon thread
            except Exception:       # noqa: BLE001 - V0 must not depend on it
                log.exception("API v1 warm-up could not start; its payloads are built on demand")
        try:
            yield
        finally:
            if v1 is not None:
                v1.stop()

    app = FastAPI(title="earnings", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    need_token = Depends(auth.check)
    v1 = mount_v1(app)                                              # read-only API v1 (app/api/v1); V0 never depends on it
    if v1 is not None:
        runner.listeners.append(lambda run: v1.invalidate())

    @app.middleware("http")
    async def no_store(request: Request, call_next):
        """Add `Cache-Control: no-store` to every response that sets no policy of its own (the figures allow 5 minutes).

        Keeps the snapshot, the job list and run output out of browser and proxy caches."""
        response = await call_next(request)
        response.headers.setdefault("Cache-Control", "no-store")
        return response

    @app.get("/api/health")
    def health():
        """GET /api/health: liveness, for anyone. The server's UTC time, the short hash of the checked-out
        commit (cached for COMMIT_TTL seconds) and whether runs are enabled (a usable token is set)."""
        return {"ok": True, "now_utc": data.datetime.now(data.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "commit": commit.get(), "runs_enabled": auth.token is not None}

    @app.get("/api/snapshot")
    async def snapshot():
        """GET /api/snapshot: every section the site shows, for anyone (app.api.data.snapshot, plus
        `source: "live"` and `runs_enabled`). Served from the cache, so it costs at most one rebuild per
        SNAPSHOT_TTL. The rebuild runs in a worker thread: it reads files and runs git, which would block
        the event loop."""
        body = await asyncio.to_thread(cache.get)
        return JSONResponse({**body, "source": "live", "runs_enabled": auth.token is not None})

    @app.get("/api/figures/{name}.png")
    def figure(name: str):
        """GET /api/figures/{name}.png: a validation figure from reports/figures, for anyone.

        404 unless `name` is lowercase letters, digits and underscores and the file exists, which also keeps
        the path inside FIGURES. The one response that may be cached (5 minutes)."""
        path = FIGURES / f"{name}.png"
        if not re.fullmatch(r"[a-z0-9_]+", name) or not path.is_file():
            raise HTTPException(404, "no such figure")
        return FileResponse(path, media_type="image/png", headers={"Cache-Control": "public, max-age=300"})

    @app.get("/api/jobs")
    def jobs():
        """GET /api/jobs: the allowlisted jobs (id, title, what each does, the command shown) and the recent
        runs without their output, for anyone. It names the commands but starts nothing."""
        return {"jobs": public_jobs(), "runs": [r.public() for r in runner.recent()],
                "runs_enabled": auth.token is not None}

    @app.post("/api/auth", status_code=204, dependencies=[need_token])
    def check_token():
        """POST /api/auth: 204 when the bearer token is right; the token dependency answers 401, 403 or 429
        otherwise. The Runs page uses it to check a token before keeping it; it does nothing else."""
        return Response(status_code=204)

    @app.post("/api/jobs/{job}/runs", status_code=201, dependencies=[need_token])
    def start(job: str):
        """POST /api/jobs/{job}/runs: start an allowlisted job and return its run record (201). Needs the run token.

        404 for an id that is not in JOBS, 409 while another job still runs. The request carries nothing but
        the job id: the command line is fixed in app.api.jobs, and no job pre-registers a prediction."""
        if job not in JOBS:
            raise HTTPException(404, "no such job")
        try:
            run = runner.start(job)
        except RuntimeError as e:
            raise HTTPException(409, str(e)) from None
        cache.invalidate()      # the job may change what the snapshot shows
        if v1 is not None:
            v1.invalidate()
        return run.public()

    @app.post("/api/runs/{run_id}/cancel", dependencies=[need_token])
    def cancel(run_id: str):
        """POST /api/runs/{run_id}/cancel: stop a running job (SIGTERM, SIGKILL after a 5 s grace). Needs the run token.

        404 when no run with that id is running: unknown, already finished, or already being cancelled."""
        if not runner.cancel(run_id):
            raise HTTPException(404, "no running job with that id")
        return {"cancelled": run_id}

    @app.get("/api/runs/{run_id}/stream", dependencies=[need_token])
    async def stream(run_id: str, request: Request, start: int = 0):
        """GET /api/runs/{run_id}/stream?start=N: the run's output as server-sent events, from absolute line N
        (default 0) on. Needs the run token. 404 for an unknown run (only the last KEEP_RUNS are kept).

        The events are described in the module docstring. The stream ends with `end` once the process has
        exited and all its output was sent, or when the client disconnects."""
        run = runner.get(run_id)
        if run is None:
            raise HTTPException(404, "no such run")

        async def events():
            """SSE frames for `run` from line `n`: `gap` if lines before the first one held were dropped, a
            `line` per line (id = its absolute 1-based number, so a client resumes with ?start=<last id>),
            then `end` with the final run record."""
            n = max(start, 0)
            while True:
                first, lines, n_next = run.chunk(n)
                if lines and first > n:
                    yield f"event: gap\ndata: {json.dumps({'lost': first - n})}\n\n"
                for i, line in enumerate(lines):
                    yield f"id: {first + i + 1}\nevent: line\ndata: {json.dumps(line)}\n\n"
                n = max(n, n_next)      # an offset past the end waits for the output to get there
                if run.finished:
                    # Output can land between the chunk() above and the process ending; send it before `end`.
                    if run.chunk(n)[1]:
                        continue
                    yield f"event: end\ndata: {json.dumps(run.public())}\n\n"
                    return
                if await request.is_disconnected():
                    return
                # Waits on a threading.Condition, so it runs off the event loop. It wakes at least every 15 s:
                # the keep-alive comment holds an idle connection open through proxies, and the loop
                # then notices a client that has left.
                if not await asyncio.to_thread(_wait, run, n):
                    yield ": keep-alive\n\n"

        return StreamingResponse(events(), media_type="text/event-stream",
                                 headers={"X-Accel-Buffering": "no", "Cache-Control": "no-store"})

    return app


def _wait(run, n: int, timeout: float = 15.0) -> bool:
    """Block until the run has output past line n or its process has ended; False on timeout."""
    with run.changed:
        return run.changed.wait_for(lambda: run.dropped + len(run.lines) > n or run.finished, timeout)


# The instance uvicorn serves (app.api.server:app). Built at import, so importing this module reads .env;
# tests build their own with create_app(token=...).
app = create_app()
