"""Shared helpers for every collector.

Only the Python standard library is used here (and in every collector), so the
scheduled GitHub Actions job can run without installing anything.
"""
from __future__ import annotations

import csv
import gzip
import json
import os
import random
import re
import time
import urllib.error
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


# --------------------------------------------------------------------------- env
def load_dotenv(path: Path = ROOT / ".env") -> None:
    """Read KEY=VALUE lines from .env into os.environ (real env vars win)."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_dotenv()

# SEC asks automated clients to identify themselves in the User-Agent header.
# Set SEC_USER_AGENT in .env if you want your own contact details in it.
SEC_USER_AGENT = os.environ.get(
    "SEC_USER_AGENT", "COMP4112-earnings-moves coursework research@example.com"
)
HTTP_USER_AGENT = os.environ.get(
    "HTTP_USER_AGENT", "COMP4112-earnings-moves/1.0 (student research project)"
)


# -------------------------------------------------------------------------- time
def now_utc() -> datetime:
    return datetime.now(UTC)


def utc_stamp(dt: datetime | None = None) -> str:
    """ISO-8601 UTC timestamp with a trailing Z, e.g. 2026-11-04T16:52:10Z."""
    return (dt or now_utc()).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


# -------------------------------------------------------------------------- http
class RateLimiter:
    """Guarantees at least `min_interval` seconds between successive calls."""

    def __init__(self, min_interval: float) -> None:
        self.min_interval = min_interval
        self._last = 0.0

    def wait(self) -> None:
        delay = self._last + self.min_interval - time.monotonic()
        if delay > 0:
            time.sleep(delay)
        self._last = time.monotonic()


_SECRET_PARAMS = re.compile(r"(?i)\b(apikey|api_key|token)=[^&\s]+")


def redact(text: str) -> str:
    """Hide API keys passed as query parameters (e.g. Alpha Vantage's apikey=...)."""
    return _SECRET_PARAMS.sub(r"\1=REDACTED", text)


class HttpError(RuntimeError):
    def __init__(self, status: int, url: str, body: str = "") -> None:
        super().__init__(redact(f"HTTP {status} for {url} {body[:200]}"))
        self.status = status


def _error_text(err: urllib.error.HTTPError) -> str:
    """Readable one-line text of an error response (bodies can be gzip-compressed)."""
    try:
        body = err.read()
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
    `extra_headers` carries API keys (e.g. Tiingo's Authorization header) so they
    never appear in URLs, logs or exception messages.
    """
    headers = {"User-Agent": user_agent, "Accept-Encoding": "gzip", **(extra_headers or {})}
    for attempt in range(retries + 1):
        if limiter:
            limiter.wait()
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = resp.read()
                if resp.headers.get("Content-Encoding") == "gzip":
                    body = gzip.decompress(body)
                return body
        except urllib.error.HTTPError as err:
            if err.code not in (429, 500, 502, 503, 504) or attempt == retries:
                raise HttpError(err.code, url, _error_text(err)) from None
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == retries:
                raise
        time.sleep(min(60, 2 ** attempt + random.random()))
    raise RuntimeError("unreachable")


def get_json(url: str, **kwargs) -> object:
    return json.loads(http_get(url, **kwargs))


# --------------------------------------------------------------------------- csv
def write_csv(path: Path, rows: Iterable[Mapping], fieldnames: Sequence[str]) -> int:
    """Write rows to CSV (gzip-compressed if the path ends in .gz). Returns row count."""
    path.parent.mkdir(parents=True, exist_ok=True)
    opener = gzip.open if path.suffix == ".gz" else open
    n = 0
    with opener(path, "wt", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow(row)
            n += 1
    return n


def append_csv(path: Path, rows: Iterable[Mapping], fieldnames: Sequence[str]) -> int:
    """Append rows to a plain CSV, writing the header first if the file is new."""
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
    append_csv(
        PROVENANCE,
        [{
            "retrieved_at_utc": utc_stamp(),
            "dataset": dataset,
            "source": source,
            "rows": rows,
            "path": str(path.relative_to(ROOT)) if path.is_absolute() else str(path),
            "notes": notes,
        }],
        PROVENANCE_FIELDS,
    )
