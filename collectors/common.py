"""Shared helpers for every collector.

Only the Python standard library is used here (and in every collector), so the
scheduled GitHub Actions job can run without installing anything.
"""
from __future__ import annotations

import csv
import gzip
import http.client
import json
import os
import random
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Mapping, Sequence
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
RAW = DATA / "raw"
LIVE = DATA / "live"
CACHE = DATA / "cache"          # big re-downloadable files; git-ignored
CONFIG = ROOT / "config"

UTC = timezone.utc
ET = ZoneInfo("America/New_York")  # US market time zone (handles EST/EDT)


# ---------------------------------------------------------------------------
# env Loading
def load_dotenv(path: Path = ROOT / ".env") -> None:
    """Read KEY=VALUE lines from .env into os.environ (real env vars win).

    APP_* keys belong to the web app (app/api/server.py reads them itself). They are skipped here so a
    job the app starts cannot get APP_RUN_TOKEN back from .env after the runner removed it."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        if key.strip().startswith("APP_"):
            continue
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


# Runs at import, and every collector imports this module: .env is loaded before any key is
# read, and before the two User-Agent constants below look at the environment.
load_dotenv()

# SEC asks automated clients to identify themselves in the User-Agent header.
# Set SEC_USER_AGENT in .env if you want your own contact details in it.
# An empty value (e.g. an unset GitHub Actions variable) falls back to the default.
SEC_USER_AGENT = (os.environ.get("SEC_USER_AGENT")
                  or "COMP4112-earnings-moves coursework research@example.com")
HTTP_USER_AGENT = (os.environ.get("HTTP_USER_AGENT")
                   or "COMP4112-earnings-moves/1.0 (student research project)")
# Since 2026-11-19 Cboe's CDN answers 403 to any request without a cboe.com Referer.
CBOE_HEADERS = {"Referer": "https://www.cboe.com/"}


# -------------------------------------------------------------------------- time
def now_utc() -> datetime:
    """The current time as an aware UTC datetime (one place to patch in tests)."""
    return datetime.now(UTC)


def utc_stamp(dt: datetime | None = None) -> str:
    """ISO-8601 UTC timestamp with a trailing Z, e.g. 2026-11-04T16:52:10Z.

    `dt` must be timezone-aware: astimezone() takes a naive datetime for the machine's local
    time and would shift the stamp without any error.
    """
    return (dt or now_utc()).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


# -------------------------------------------------------------------------- http
class RateLimiter:
    """Guarantees at least `min_interval` seconds between successive calls."""

    def __init__(self, min_interval: float) -> None:
        """`min_interval` is in seconds. Timing uses time.monotonic(), so a change of the system
        clock cannot shorten or stretch the gap. Not thread-safe: the collectors send their
        requests one after another.
        """
        self.min_interval = min_interval
        self._last = 0.0

    def wait(self) -> None:
        """Sleep until `min_interval` seconds have passed since the previous call."""
        delay = self._last + self.min_interval - time.monotonic()
        if delay > 0:
            time.sleep(delay)
        self._last = time.monotonic()


# Any query key that names a secret (apikey, api_key, access_token, client_secret, password, ...).
_SECRET_PARAMS = re.compile(r"(?i)\b([\w-]*(?:api[_-]?key|token|secret|passw(?:or)?d)[\w-]*)=[^&\s]+")
# 'Authorization: Token KEY', also inside a dict repr: {'Authorization': 'Bearer KEY'}.
_AUTH_HEADER = re.compile(r"(?i)(authorization['\"]?\s*[:=]?\s*['\"]?\w+\s+)[^\s,;'\"}]+")
# Names of environment variables that hold a secret (ALPHAVANTAGE_API_KEY, TIINGO_API_KEY,
# APP_RUN_TOKEN, ...). redact() masks their literal values wherever they turn up.
_SECRET_ENV_NAME = re.compile(r"(?i)(api_?key|token|secret|password)$")


def redact(text: str) -> str:
    """Hide secrets in text that may reach a log, an exception message or the provenance file.

    Three layers, so a key cannot leak just because its format is unexpected:
    query parameters whose name contains apikey/token/secret/password (Alpha Vantage's
    ...&apikey=KEY), Authorization header values
    (Tiingo's 'Token KEY'), and the literal value of any environment variable whose
    name ends in API_KEY, TOKEN, SECRET or PASSWORD (EDGE_CASES G.42).
    """
    text = _SECRET_PARAMS.sub(r"\1=REDACTED", text)
    text = _AUTH_HEADER.sub(r"\1REDACTED", text)
    for name, value in os.environ.items():
        # Short values (empty or a few characters) are skipped: replacing them would mangle
        # ordinary text, and a real key is much longer.
        if len(value) >= 8 and _SECRET_ENV_NAME.search(name):
            text = text.replace(value, "REDACTED")
    return text


class HttpError(RuntimeError):
    """A non-retryable (or retries-exhausted) HTTP error; `.status` is the status code.

    The message is redacted, so a URL carrying an API key can be logged safely.
    """

    def __init__(self, status: int, url: str, body: str = "") -> None:
        """`body` is the response text; only its first 200 characters go into the message, so
        a whole HTML error page cannot flood a log line.
        """
        super().__init__(redact(f"HTTP {status} for {url} {body[:200]}"))
        self.status = status


class _KeepKeysAtHome(urllib.request.HTTPRedirectHandler):
    """Follow redirects, but never send the Authorization header to a different host.

    urllib forwards every request header on a redirect, so a redirect to another
    host would hand it the API key (Tiingo sends its key in this header). A downgrade
    from https to http on the same host would send it in clear text, so the scheme counts too.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        """Build the redirected request, minus the Authorization header if the origin changes."""
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None and _origin(newurl) != _origin(req.full_url):
            new.remove_header("Authorization")
        return new


def _origin(url: str) -> tuple[str, str]:
    """(scheme, host[:port]) of a URL, lower-cased: what must match for a key to be re-sent."""
    # _origin("https://API.Tiingo.com/tiingo/daily/aapl/prices") -> ("https", "api.tiingo.com")
    # _origin("http://localhost:8080/path")                      -> ("http", "localhost:8080")
    parts = urllib.parse.urlsplit(url)
    return parts.scheme.lower(), parts.netloc.lower()


# Every request goes through this opener, not urllib.request.urlopen: that is what puts the
# redirect guard above in force.
_opener = urllib.request.build_opener(_KeepKeysAtHome)


def _error_text(err: urllib.error.HTTPError) -> str:
    """Readable one-line text of an error response (bodies can be gzip-compressed)."""
    try:
        body = err.read()
        # b"\x1f\x8b" is the gzip magic number: a compressed body is recognised even when the
        # Content-Encoding header does not say so.
        if err.headers.get("Content-Encoding") == "gzip" or body[:2] == b"\x1f\x8b":
            body = gzip.decompress(body)
        text = body.decode("utf-8", "replace")
    except Exception:  # noqa: BLE001 - the status code matters more than the body
        return ""
    return " ".join("".join(c if c.isprintable() else " " for c in text).split())


def http_get(
    url: str,
    *,
    user_agent: str = HTTP_USER_AGENT,
    limiter: RateLimiter | None = None,
    retries: int = 4,
    timeout: float = 60.0,
    extra_headers: Mapping[str, str] | None = None,
) -> bytes:
    """GET a URL politely.

    Retries with exponential back-off on 429, 5xx and network errors; raises
    HttpError straight away on other 4xx codes (e.g. 404 = no such ticker).
    `retries` counts attempts after the first one (retries=4 allows five requests).
    `extra_headers` carries API keys (e.g. Tiingo's Authorization header) so they
    never appear in URLs, logs or exception messages.
    """
    # urllib never decompresses for us: ask for gzip (smaller transfers) and unpack it below.
    headers = {"User-Agent": user_agent, "Accept-Encoding": "gzip", **(extra_headers or {})}
    for attempt in range(retries + 1):
        if limiter:
            limiter.wait()
        try:
            req = urllib.request.Request(url, headers=headers)
            with _opener.open(req, timeout=timeout) as resp:
                body = resp.read()
                if resp.headers.get("Content-Encoding") == "gzip":
                    body = gzip.decompress(body)
                return body
        except urllib.error.HTTPError as err:
            try:
                if err.code not in (429, 500, 502, 503, 504) or attempt == retries:
                    raise HttpError(err.code, url, _error_text(err)) from None
            finally:
                err.close()             # an error response holds its socket until closed
        except (OSError, http.client.HTTPException):
            # URLError, timeouts, resets and TLS errors are OSErrors; HTTPException covers a
            # response cut off mid-body (IncompleteRead) or a garbled status line.
            if attempt == retries:
                raise
        # Back-off of 1, 2, 4, 8 ... s plus up to 1 s of jitter, so jobs that fail together do not
        # retry in step; capped at 60 s.
        time.sleep(min(60, 2 ** attempt + random.random()))
    raise RuntimeError("unreachable")


def get_json(url: str, **kwargs) -> object:
    """GET a URL (same arguments as `http_get`) and parse the body as JSON."""
    return json.loads(http_get(url, **kwargs))


# --------------------------------------------------------------------------- csv
def write_csv(path: Path, rows: Iterable[Mapping], fieldnames: Sequence[str]) -> int:
    """Write rows to CSV (gzip-compressed if the path ends in .gz). Returns row count.

    The file is written under a temporary name and moved into place at the end, so a
    crash or a full disk never leaves a truncated file where a resumable job (which
    skips tickers that already have a file) would mistake it for a finished one.
    Keys in a row that are not in `fieldnames` are ignored: `fieldnames` alone sets the columns.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    opener = gzip.open if path.suffix == ".gz" else open
    n = 0
    try:
        with opener(tmp, "wt", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=fieldnames, extrasaction="ignore")
            writer.writeheader()
            for row in rows:
                writer.writerow(row)
                n += 1
        os.replace(tmp, path)
    # BaseException, so Ctrl-C and SystemExit also remove the half-written temporary file.
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return n


def append_csv(path: Path, rows: Iterable[Mapping], fieldnames: Sequence[str]) -> int:
    """Append rows to a plain CSV, writing the header first if the file is new.

    Appends in place, so unlike write_csv it is not atomic; its only caller is the provenance
    log, which appends one short row at a time.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    new_file = not path.exists()
    n = 0
    with open(path, "a", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames, extrasaction="ignore")
        if new_file:
            writer.writeheader()
        for row in rows:
            writer.writerow(row)
            n += 1
    return n


def read_csv(path: Path) -> list[dict]:
    """Read a (gzip-compressed if .gz) CSV into a list of dicts of strings."""
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


# ---------------------------------------------------------------- provenance log
PROVENANCE = DATA / "_provenance.csv"
PROVENANCE_FIELDS = ["retrieved_at_utc", "dataset", "source", "rows", "path", "notes"]


def log_provenance(dataset: str, source: str, rows: int, path: Path, notes: str = "") -> None:
    """One line per collection run: what was fetched, from where, and when.

    This file is the audit trail for the report's 'robustness of the data' section.
    """
    try:
        shown = str(path.relative_to(ROOT))
    except ValueError:      # output written outside the project (e.g. --out /tmp/x)
        shown = str(path)
    # dataset, source and notes can carry exception text (and with it a URL holding a key), so
    # all three are redacted.
    append_csv(
        PROVENANCE,
        [{
            "retrieved_at_utc": utc_stamp(),
            "dataset": redact(dataset),
            "source": redact(source),
            "rows": rows,
            "path": shown,
            "notes": redact(notes),
        }],
        PROVENANCE_FIELDS,
    )
