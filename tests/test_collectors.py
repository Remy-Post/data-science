"""Collectors: secret redaction, HTTP retries and redirects, rate-limit detection, resumable pulls.

Standard library + collectors only (no pandas, no conftest fixtures, no pytest import):
    python -m pytest --noconftest tests/test_collectors.py
Nothing here touches the real network, data folder, provenance log or .env: every key is a
made-up string, HTTP goes to throw-away servers on 127.0.0.1 or to fakes, and output paths are
temporary folders.
"""
from __future__ import annotations

import ast
import contextlib
import gzip
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from collectors import av_earnings, common, live_tickers, prices_tiingo, sec_events
from collectors.common import HttpError, RateLimiter, redact

_t = unittest.TestCase()
ROOT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).parent / "fixtures"
KEY = "tk-9f3a71c0de55"            # a made-up key; never a real one


# ================================================================== redaction (G.42)
def test_query_string_keys_are_hidden_whatever_their_spelling():
    url = "https://www.alphavantage.co/query?function=EARNINGS&symbol=IBM&apikey=SEKRET123&x=1"
    assert redact(url) == "https://www.alphavantage.co/query?function=EARNINGS&symbol=IBM&apikey=REDACTED&x=1"
    for text in ("?API_KEY=SEKRET123", "&ApiKey=SEKRET123", "?token=SEKRET123", "&access_token=SEKRET123",
                 "?client_secret=SEKRET123", "?password=SEKRET123", "&x-api-key=SEKRET123&y=2"):
        assert "SEKRET123" not in redact(text), text
    assert redact("?symbol=IBM&function=EARNINGS") == "?symbol=IBM&function=EARNINGS"     # nothing to hide


def test_authorization_header_values_are_hidden_in_every_shape():
    for text in ("Authorization: Token SEKRET123", "authorization: bearer SEKRET123.abc-def",
                 "headers={'Authorization': 'Token SEKRET123', 'Accept': 'x'}",
                 'headers={"Authorization": "Bearer SEKRET123"}'):
        out = redact(text)
        assert "SEKRET123" not in out and "REDACTED" in out, text
    assert "Token REDACTED" in redact("Authorization: Token SEKRET123")      # the scheme stays readable
    assert "'Accept': 'x'" in redact("{'Authorization': 'Token SEKRET123', 'Accept': 'x'}")


def test_literal_environment_values_are_hidden_when_the_variable_name_says_secret():
    env = {"ZZ_API_KEY": "literal-key-0123456", "ZZ_GH_TOKEN": "literal-token-98765", "ZZ_DB_PASSWORD": "literal-pass-4321",
           "ZZ_CLIENT_SECRET": "literal-secret-777", "ZZ_CITY": "Barrie-Ontario", "ZZ_SHORT_TOKEN": "abc"}
    with mock.patch.dict(os.environ, env):
        text = " | ".join(env.values())
        out = redact(text)
    for name in ("ZZ_API_KEY", "ZZ_GH_TOKEN", "ZZ_DB_PASSWORD", "ZZ_CLIENT_SECRET"):
        assert env[name] not in out, name
    assert "Barrie-Ontario" in out                    # not a secret-looking name
    assert out.split(" | ")[-1] == "abc"              # too short to mask safely (would mangle ordinary words)


def test_http_error_message_is_redacted_and_keeps_the_status():
    err = HttpError(403, "https://api.example.com/q?apikey=SEKRET123&s=1", "denied Authorization: Token SEKRET123")
    assert err.status == 403 and "SEKRET123" not in str(err) and "HTTP 403" in str(err)
    assert len(str(HttpError(500, "u", "x" * 5000))) < 300                 # bodies are truncated


def test_provenance_notes_source_and_dataset_are_redacted():
    with tempfile.TemporaryDirectory() as tmp, mock.patch.object(common, "PROVENANCE", Path(tmp) / "p.csv"):
        common.log_provenance("d?apikey=SEKRET123", "https://x/q?apikey=SEKRET123", 1, Path(tmp) / "o.csv",
                              "FAILED: Authorization: Token SEKRET123")
        assert "SEKRET123" not in (Path(tmp) / "p.csv").read_text()


def test_provenance_path_outside_the_project_is_logged_in_full_and_inside_is_relative():
    with tempfile.TemporaryDirectory() as tmp:
        log = Path(tmp) / "provenance.csv"
        outside = Path(tmp) / "elsewhere" / "x.csv.gz"
        inside = ROOT / "data" / "raw" / "x.csv.gz"
        with mock.patch.object(common, "PROVENANCE", log):
            common.log_provenance("a", "src", 3, outside)
            common.log_provenance("b", "src", 4, inside, "note")
        lines = log.read_text().splitlines()
    assert lines[0] == ",".join(common.PROVENANCE_FIELDS) and len(lines) == 3          # header written once
    assert str(outside) in lines[1]
    assert "data/raw/x.csv.gz" in lines[2] and str(ROOT) not in lines[2] and lines[2].endswith("note")


# ================================================================== local HTTP server for http_get
class Server:
    """A throw-away HTTP server on 127.0.0.1; routes[path](request) -> (status, headers, body)."""

    def __init__(self, routes):
        self.routes, self.seen = routes, []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                outer.seen.append((self.path, {k.lower(): v for k, v in self.headers.items()}))
                status, headers, body = outer.routes[self.path.split("?")[0]](self)
                self.send_response(status)
                for k, v in headers.items():
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def __enter__(self):
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()


def no_sleep():
    return mock.patch.object(common.time, "sleep", lambda s: None)


def test_http_get_retries_503_with_backoff_then_returns_the_body():
    hits = []

    def flaky(req):
        hits.append(1)
        return (503, {}, b"busy") if len(hits) < 3 else (200, {}, b"ok")

    sleeps = []
    with Server({"/flaky": flaky}) as srv, mock.patch.object(common.time, "sleep", sleeps.append):
        assert common.http_get(srv.url + "/flaky") == b"ok"
    assert len(hits) == 3 and len(sleeps) == 2 and 1 <= sleeps[0] < 2 and 2 <= sleeps[1] < 3   # 2**attempt + jitter


def test_http_get_gives_up_after_the_retry_budget_and_reports_the_status():
    with Server({"/down": lambda r: (429, {}, b"error code: 1015")}) as srv, no_sleep():
        with _t.assertRaises(HttpError) as ctx:
            common.http_get(srv.url + "/down", retries=2)
    assert ctx.exception.status == 429 and "error code: 1015" in str(ctx.exception)
    assert len(srv.seen) == 3                                                   # first try + 2 retries


def test_http_get_fails_fast_on_client_errors_without_leaking_the_key():
    with Server({"/q": lambda r: (404, {}, b"Not Found")}) as srv, no_sleep():
        with _t.assertRaises(HttpError) as ctx:
            common.http_get(srv.url + "/q?apikey=SEKRET123")
    assert ctx.exception.status == 404 and len(srv.seen) == 1 and "SEKRET123" not in str(ctx.exception)


def test_http_get_decodes_gzip_bodies_and_error_bodies():
    packed = gzip.compress(b'{"a": 1}')
    err = gzip.compress(b"quota   exhausted\n")
    with Server({"/z": lambda r: (200, {"Content-Encoding": "gzip"}, packed),
                 "/e": lambda r: (403, {"Content-Encoding": "gzip"}, err)}) as srv:
        assert common.http_get(srv.url + "/z") == b'{"a": 1}'
        with _t.assertRaises(HttpError) as ctx:
            common.http_get(srv.url + "/e")
    assert "quota exhausted" in str(ctx.exception)


def test_authorization_header_is_sent_but_never_forwarded_to_another_host():
    """Tiingo's key travels in this header: a redirect to a different origin must not carry it."""
    with Server({"/final": lambda r: (200, {}, b"elsewhere")}) as other, \
            Server({"/go": lambda r: (302, {"Location": other.url + "/final"}, b""),
                    "/stay": lambda r: (302, {"Location": "/final"}, b""),
                    "/final": lambda r: (200, {}, b"home")}) as home:
        headers = {"Authorization": f"Token {KEY}"}
        assert common.http_get(home.url + "/go", extra_headers=headers) == b"elsewhere"
        assert common.http_get(home.url + "/stay", extra_headers=headers) == b"home"
    assert home.seen[0][1]["authorization"] == f"Token {KEY}"                   # sent to the host we asked
    assert "authorization" not in other.seen[0][1]                              # stripped on the cross-host hop
    assert home.seen[-1][0] == "/final" and home.seen[-1][1]["authorization"] == f"Token {KEY}"   # same host: kept


def test_origin_includes_the_scheme_so_an_https_to_http_downgrade_loses_the_key():
    assert common._origin("https://api.x.com/a") == ("https", "api.x.com")
    assert common._origin("HTTPS://API.X.COM:443/a") != common._origin("http://api.x.com/a")
    assert common._origin("http://127.0.0.1:1/a") != common._origin("http://127.0.0.1:2/a")


def test_http_get_sends_a_declared_user_agent():
    with Server({"/ua": lambda r: (200, {}, b"x")}) as srv:
        common.http_get(srv.url + "/ua", user_agent="COMP4112-test/1.0")
    assert srv.seen[0][1]["user-agent"] == "COMP4112-test/1.0"


def test_a_truncated_response_is_retried_as_a_network_error():
    """A body cut off mid-stream (IncompleteRead) is transient, like a reset connection."""
    import http.client
    calls = []

    class Cut:
        headers = {}

        def read(self):
            raise http.client.IncompleteRead(b"par")

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    class Good(Cut):
        def read(self):
            return b"whole"

    def fake_open(req, timeout=None):
        calls.append(1)
        return Cut() if len(calls) == 1 else Good()

    with mock.patch.object(common._opener, "open", fake_open), no_sleep():
        assert common.http_get("http://example.invalid/x") == b"whole"
    assert len(calls) == 2


def test_rate_limiter_enforces_the_minimum_gap():
    now, slept = [100.0], []
    with mock.patch.object(common.time, "monotonic", lambda: now[0]), \
            mock.patch.object(common.time, "sleep", lambda s: (slept.append(round(s, 3)), now.__setitem__(0, now[0] + s))):
        limiter = RateLimiter(1.0)
        limiter.wait()                    # first call: no wait
        now[0] += 0.25
        limiter.wait()                    # 0.25 s after the first: waits 0.75 s
        now[0] += 5
        limiter.wait()                    # long after: no wait
    assert slept == [0.75]


# ================================================================== files
def test_write_csv_is_atomic_and_handles_gzip():
    with tempfile.TemporaryDirectory() as tmp:
        plain, packed = Path(tmp) / "a.csv", Path(tmp) / "b" / "c.csv.gz"
        assert common.write_csv(plain, [{"x": 1, "y": "a,b"}], ["x", "y"]) == 1
        assert common.write_csv(packed, ({"x": i} for i in range(3)), ["x"]) == 3
        assert common.read_csv(plain) == [{"x": "1", "y": "a,b"}]
        assert [r["x"] for r in common.read_csv(packed)] == ["0", "1", "2"]
        assert gzip.open(packed).read(1) == b"x"                               # really gzip, header first

        def exploding():
            yield {"x": 9}
            raise RuntimeError("disk full")

        with _t.assertRaises(RuntimeError):
            common.write_csv(plain, exploding(), ["x"])
        assert common.read_csv(plain) == [{"x": "1", "y": "a,b"}]               # the old file survives intact
        assert [p.name for p in Path(tmp).rglob("*.tmp")] == []                  # and no partial file is left


def test_append_csv_writes_the_header_once():
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "log.csv"
        common.append_csv(path, [{"a": 1}], ["a"])
        common.append_csv(path, [{"a": 2}, {"a": 3}], ["a"])
        assert path.read_text().split() == ["a", "1", "2", "3"]


def test_load_dotenv_parses_lines_and_real_environment_wins():
    with tempfile.TemporaryDirectory() as tmp:
        env_file = Path(tmp) / ".env"
        env_file.write_text('# comment\n\nZZ_A=plain\nZZ_B = "quoted value"\nZZ_C=\'single\'\nnot a pair\nZZ_KEEP=fromfile\n')
        with mock.patch.dict(os.environ, {"ZZ_KEEP": "fromshell"}):
            common.load_dotenv(env_file)
            got = {k: os.environ.get(k) for k in ("ZZ_A", "ZZ_B", "ZZ_C", "ZZ_KEEP")}
            for k in ("ZZ_A", "ZZ_B", "ZZ_C"):
                os.environ.pop(k, None)
    assert got == {"ZZ_A": "plain", "ZZ_B": "quoted value", "ZZ_C": "single", "ZZ_KEEP": "fromshell"}
    common.load_dotenv(Path(tempfile.gettempdir()) / "definitely-missing.env")      # no file: silently nothing


# ================================================================== Alpha Vantage (G.39)
def fake_get(body):
    """http_get stand-in returning `body` (bytes) or raising it (an exception)."""
    def get(url, **kwargs):
        get.urls.append(url)
        if isinstance(body, Exception):
            raise body
        return body
    get.urls = []
    return get


def av_query(body):
    with mock.patch.dict(os.environ, {"ALPHAVANTAGE_API_KEY": KEY}), mock.patch.object(av_earnings, "http_get", fake_get(body)):
        return av_earnings.query("function=EARNINGS&symbol=IBM", None)


def test_av_information_and_note_messages_with_http_200_are_rate_limits():
    for key in ("Information", "Note"):
        body = json.dumps({key: "Thank you for using Alpha Vantage! The standard API rate limit is 25 requests per day."}).encode()
        with _t.assertRaises(av_earnings.RateLimited) as ctx:
            av_query(body)
        assert "25 requests per day" in str(ctx.exception)


def test_av_rate_limit_message_that_echoes_the_key_is_redacted():
    body = json.dumps({"Information": f"... your API key apikey={KEY} has reached the limit"}).encode()
    with _t.assertRaises(av_earnings.RateLimited) as ctx:
        av_query(body)
    assert KEY not in str(ctx.exception)


def test_av_error_message_is_an_http_error_and_good_data_passes_through():
    with _t.assertRaises(HttpError) as ctx:
        av_query(b'{"Error Message": "Invalid API call."}')
    assert ctx.exception.status == 400
    good = b'{"symbol": "IBM", "quarterlyEarnings": []}'
    assert av_query(good) == good
    csv_body = b"symbol,name,reportDate\nIBM,IBM,2026-11-04\n"
    assert av_query(csv_body) == csv_body                       # the calendar is CSV, not JSON
    assert av_query(b"{ not really json") == b"{ not really json"      # left for the caller to judge


def test_av_key_goes_in_the_url_but_never_into_messages():
    get = fake_get(b'{"quarterlyEarnings": []}')
    with mock.patch.dict(os.environ, {"ALPHAVANTAGE_API_KEY": KEY}), mock.patch.object(av_earnings, "http_get", get):
        av_earnings.query("function=EARNINGS&symbol=IBM", None)
    assert get.urls == [f"https://www.alphavantage.co/query?function=EARNINGS&symbol=IBM&apikey={KEY}"]
    with mock.patch.dict(os.environ, {"ALPHAVANTAGE_API_KEY": ""}):
        with _t.assertRaises(SystemExit):
            av_earnings.api_key()


def quarters_body(n=2):
    return json.dumps({"symbol": "X", "quarterlyEarnings": [
        {"fiscalDateEnding": "2026-09-30", "reportedDate": f"2026-{10 + i}-0{i + 1}"} for i in range(n)]}).encode()


def run_av_main(args, bodies, out_dir):
    """av_earnings.main with scripted responses (consumed in order); returns (stdout, requested symbols)."""
    seen, queue = [], list(bodies)

    def get(url, **kwargs):
        seen.append(url)
        item = queue.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    out = io.StringIO()
    with mock.patch.dict(os.environ, {"ALPHAVANTAGE_API_KEY": KEY}), mock.patch.object(av_earnings, "http_get", get), \
            mock.patch.object(av_earnings, "OUT_DIR", out_dir), mock.patch.object(av_earnings, "log_provenance", lambda *a, **k: None), \
            mock.patch.object(av_earnings, "ordered_tickers", lambda: ["AAA", "BBB", "CCC"]), contextlib.redirect_stdout(out):
        av_earnings.main(args)
    return out.getvalue(), [u.split("symbol=")[1].split("&")[0] for u in seen if "symbol=" in u]


def test_av_run_stops_at_the_first_rate_limit_and_resumes_where_it_left_off():
    limit = json.dumps({"Information": "rate limit reached"}).encode()
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        text, asked = run_av_main([], [quarters_body(), limit], out_dir)
        assert asked == ["AAA", "BBB"] and "Stopped: Alpha Vantage rate limit" in text
        assert sorted(p.name for p in out_dir.iterdir()) == ["AAA.json"]          # nothing saved for the limited call
        assert "2 tickers still to fetch" in text
        text, asked = run_av_main([], [quarters_body(), quarters_body()], out_dir)     # next day
        assert asked == ["BBB", "CCC"] and "0 tickers still to fetch" in text        # AAA is not asked for again


def test_av_budget_failed_tickers_and_refresh():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        text, asked = run_av_main(["--max-requests", "2"], [HttpError(400, "u", "Invalid API call"), quarters_body()], out_dir)
        assert asked == ["AAA", "BBB"] and "AAA: FAILED" in text and sorted(p.name for p in out_dir.iterdir()) == ["BBB.json"]
        text, asked = run_av_main(["--tickers", "BBB", "--refresh"], [quarters_body(1)], out_dir)
        assert asked == ["BBB"]                                                     # --refresh refetches an existing file
        text, asked = run_av_main(["--tickers", "BBB"], [], out_dir)
        assert asked == []                                                          # without it the file is final


def test_av_calendar_must_be_a_csv_before_it_becomes_the_newest_calendar():
    with tempfile.TemporaryDirectory() as tmp, mock.patch.object(av_earnings, "OUT_DIR", Path(tmp)), \
            mock.patch.object(av_earnings, "log_provenance", lambda *a, **k: None), \
            mock.patch.dict(os.environ, {"ALPHAVANTAGE_API_KEY": KEY}), contextlib.redirect_stdout(io.StringIO()):
        with mock.patch.object(av_earnings, "http_get", fake_get(b"<html>Please try again later</html>")):
            with _t.assertRaises(ValueError):
                av_earnings.fetch_calendar(None)
        assert list(Path(tmp).iterdir()) == []
        with mock.patch.object(av_earnings, "http_get", fake_get(b"symbol,name,reportDate\nIBM,IBM,2026-11-04\n")):
            path = av_earnings.fetch_calendar(None)
        assert path.name == f"calendar_{date.today().isoformat()}.csv" and path.read_text().startswith("symbol,")


def test_av_ordered_tickers_skip_goog_and_start_with_the_live_window_reporters():
    order = av_earnings.ordered_tickers()
    assert "GOOG" not in order and "GOOGL" in order and order[:3] == ["ARM", "QCOM", "APP"]
    assert len(order) == len(set(order))


# ================================================================== Tiingo (G.38): resumable, --update, flat bars
FIELDS = prices_tiingo.FIELDS


def bar(day, o=10.0, h=11.0, lo=9.0, c=10.5, v=1000, div=0.0, split=1.0, tz=False):
    """One Tiingo bar (as the API returns it, or as stored when tz=False)."""
    return {"date": day + ("T00:00:00.000Z" if tz else ""), "open": o, "high": h, "low": lo, "close": c, "volume": v,
            "adjOpen": o, "adjHigh": h, "adjLow": lo, "adjClose": c, "adjVolume": v, "divCash": div, "splitFactor": split}


def flat(day, price=56.28, v=14_273_900, tz=False):
    return bar(day, price, price, price, price, v, tz=tz)


class FakeTiingo:
    """http_get stand-in: answers by the startDate in the URL; records every request."""

    def __init__(self, by_start=None, default=()):
        self.by_start, self.default, self.requests = by_start or {}, list(default), []

    def __call__(self, url, **kwargs):
        start = url.split("startDate=")[1].split("&")[0]
        self.requests.append({"url": url, "start": start, "headers": kwargs.get("extra_headers") or {}})
        answer = self.by_start.get(start, self.default)
        if isinstance(answer, Exception):
            raise answer
        if isinstance(answer, bytes):
            return answer
        return json.dumps([{**b, "date": b["date"] + "T00:00:00.000Z"} if "T" not in b["date"] else b for b in answer]).encode()


def stored(out_dir, ticker, bars):
    common.write_csv(out_dir / f"{ticker}.csv.gz", bars, FIELDS)


def read_stored(out_dir, ticker):
    return common.read_csv(out_dir / f"{ticker}.csv.gz")


def run_tiingo(out_dir, tickers, fake, *, start="2003-01-01", end="2026-11-04", update=False, force=False):
    """prices_tiingo.run against a fake API and a temp folder; returns (stdout, provenance calls)."""
    out, provenance = io.StringIO(), []
    with mock.patch.dict(os.environ, {"TIINGO_API_KEY": KEY}), mock.patch.object(prices_tiingo, "OUT_DIR", out_dir), \
            mock.patch.object(prices_tiingo, "http_get", fake), mock.patch.object(prices_tiingo.time, "sleep", lambda s: None), \
            mock.patch.object(prices_tiingo, "log_provenance", lambda *a: provenance.append(a)), contextlib.redirect_stdout(out):
        prices_tiingo.run(tickers, start, end, update, force, 0)
    return out.getvalue(), provenance


def test_tiingo_first_pull_is_resumable_and_only_fetches_missing_tickers():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        stored(out_dir, "AAA", [bar("2026-11-02")])
        before = (out_dir / "AAA.csv.gz").read_bytes()
        fake = FakeTiingo(default=[bar("2026-11-02"), bar("2026-11-03")])
        text, _ = run_tiingo(out_dir, ["AAA", "BBB"], fake)
        assert [r["url"].split("/daily/")[1].split("/")[0] for r in fake.requests] == ["BBB"]
        assert fake.requests[0]["start"] == "2003-01-01" and "done=1 skipped=1 failed=0" in text
        assert (out_dir / "AAA.csv.gz").read_bytes() == before                      # an existing file is not even rewritten
        assert [r["date"] for r in read_stored(out_dir, "BBB")] == ["2026-11-02", "2026-11-03"]
        run_tiingo(out_dir, ["AAA", "BBB"], fake)
        assert len(fake.requests) == 1                                              # a second run costs no request


def test_tiingo_corrupt_empty_or_headerless_files_count_as_missing():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        (out_dir / "BAD.csv.gz").write_bytes(b"\x1f\x8b\x08\x00 truncated")        # cut-off gzip
        (out_dir / "TXT.csv.gz").write_bytes(b"this is not gzip at all")
        stored(out_dir, "EMP", [])                                                  # header only
        fake = FakeTiingo(default=[bar("2026-11-03")])
        text, _ = run_tiingo(out_dir, ["BAD", "TXT", "EMP"], fake)
        assert len(fake.requests) == 3 and "done=3" in text
        assert all(read_stored(out_dir, t)[0]["date"] == "2026-11-03" for t in ("BAD", "TXT", "EMP"))


def test_tiingo_request_keeps_the_key_in_the_header_only():
    with tempfile.TemporaryDirectory() as tmp:
        fake = FakeTiingo(default=[bar("2026-11-03")])
        text, provenance = run_tiingo(Path(tmp), ["BRK.B"], fake)
    request = fake.requests[0]
    assert request["headers"]["Authorization"] == f"Token {KEY}" and KEY not in request["url"]
    assert "/daily/BRK-B/prices" in request["url"] and "endDate=2026-11-04" in request["url"]     # dot -> dash
    assert KEY not in text and KEY not in repr(provenance)


def test_tiingo_update_appends_only_the_days_after_the_last_stored_one():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        stored(out_dir, "AAA", [bar("2026-10-30"), bar("2026-11-02")])
        fake = FakeTiingo({"2026-11-03": [bar("2026-11-03", c=12.0), bar("2026-11-04", c=12.5)]})
        text, provenance = run_tiingo(out_dir, ["AAA"], fake, update=True)
        assert [r["start"] for r in fake.requests] == ["2026-11-03"]
        rows = read_stored(out_dir, "AAA")
        assert [r["date"] for r in rows] == ["2026-10-30", "2026-11-02", "2026-11-03", "2026-11-04"]
        assert rows[0]["close"] == "10.5" and rows[3]["close"] == "12.5" and "done=1" in text
        assert provenance[0][-1].endswith("update")


def test_tiingo_update_skips_when_the_file_is_current_or_nothing_new_came_out():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        stored(out_dir, "AAA", [bar("2026-11-04")])
        stored(out_dir, "BBB", [bar("2026-10-30")])                                  # Friday; the API has nothing for the weekend
        before = (out_dir / "BBB.csv.gz").read_bytes()
        fake = FakeTiingo(default=[])
        text, _ = run_tiingo(out_dir, ["AAA", "BBB"], fake, update=True)
        assert [r["start"] for r in fake.requests] == ["2026-10-31"]                 # AAA: no request at all
        assert "done=0 skipped=2" in text and (out_dir / "BBB.csv.gz").read_bytes() == before


def test_tiingo_update_refetches_everything_after_a_split_or_dividend():
    for event in ({"split": 2.0}, {"div": 0.5}):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp)
            stored(out_dir, "AAA", [bar("2026-11-02", c=20.0)])
            full = [bar("2026-11-02", c=10.0), bar("2026-11-03", c=10.2)]
            fake = FakeTiingo({"2026-11-03": [bar("2026-11-03", c=10.2, **event)], "2003-01-01": full})
            run_tiingo(out_dir, ["AAA"], fake, update=True)
            assert [r["start"] for r in fake.requests] == ["2026-11-03", "2003-01-01"], event
            assert [r["close"] for r in read_stored(out_dir, "AAA")] == ["10.0", "10.2"]   # history rescaled, not mixed


def test_tiingo_force_refetches_every_ticker_in_full():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        stored(out_dir, "AAA", [bar("2026-11-02", c=1.0)])
        fake = FakeTiingo(default=[bar("2026-11-02", c=2.0)])
        run_tiingo(out_dir, ["AAA"], fake, force=True)
        assert fake.requests[0]["start"] == "2003-01-01" and read_stored(out_dir, "AAA")[0]["close"] == "2.0"


# ---- flat placeholder bars (ADSK 2014-08-15: open = high = low = close, 14 M shares)
def test_is_flat_means_all_four_prices_equal_with_volume():
    assert prices_tiingo.is_flat(flat("2014-08-15"))
    assert prices_tiingo.is_flat({k: str(v) for k, v in flat("2014-08-15").items()})          # as read back from a CSV
    assert not prices_tiingo.is_flat(flat("2014-08-15", v=0))             # a halted, no-volume day is not a placeholder
    assert not prices_tiingo.is_flat(bar("2014-08-15"))
    assert not prices_tiingo.is_flat(bar("2014-08-15", o=10.0, h=10.0, lo=10.0, c=10.01))
    assert not prices_tiingo.is_flat({"open": "", "high": "", "low": "", "close": "", "volume": ""})
    assert not prices_tiingo.is_flat({})


def test_update_start_is_the_first_of_the_trailing_flat_bars():
    rows = [bar("2026-10-29"), flat("2026-10-30"), bar("2026-11-02"), flat("2026-11-03"), flat("2026-11-04")]
    assert prices_tiingo.update_start(rows) == "2026-11-03"              # the earlier flat bar is history, not trailing
    assert prices_tiingo.update_start(rows[:3]) == "2026-11-03"          # no trailing flat bar: the day after the last
    assert prices_tiingo.update_start([flat("2026-11-02")]) == "2026-11-02"
    assert prices_tiingo.update_start(list(reversed(rows))) == "2026-11-03"   # file order does not matter


def test_update_replaces_a_trailing_flat_bar_with_the_real_one():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        stored(out_dir, "AAA", [bar("2026-11-02"), flat("2026-11-03", price=10.5)])
        real = bar("2026-11-03", o=10.6, h=11.2, lo=10.4, c=11.0, v=2_000_000)
        fake = FakeTiingo({"2026-11-03": [real, bar("2026-11-04", c=11.1)]})
        text, _ = run_tiingo(out_dir, ["AAA"], fake, update=True)
        assert [r["start"] for r in fake.requests] == ["2026-11-03"]                # refetched from the flat bar, not after it
        rows = read_stored(out_dir, "AAA")
        assert [r["date"] for r in rows] == ["2026-11-02", "2026-11-03", "2026-11-04"]      # replaced, not duplicated
        assert rows[1]["close"] == "11.0" and rows[1]["high"] == "11.2" and not prices_tiingo.is_flat(rows[1])


def test_flat_bar_on_the_last_day_is_refetched_even_though_the_file_reaches_the_end_date():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        stored(out_dir, "AAA", [bar("2026-11-03"), flat("2026-11-04")])
        fake = FakeTiingo({"2026-11-04": [bar("2026-11-04", c=11.0, h=11.5)]})
        run_tiingo(out_dir, ["AAA"], fake, update=True, end="2026-11-04")
        assert [r["start"] for r in fake.requests] == ["2026-11-04"]
        assert read_stored(out_dir, "AAA")[-1]["high"] == "11.5"


def test_flat_bar_that_tiingo_still_reports_flat_leaves_the_file_alone():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        stored(out_dir, "AAA", [bar("2026-11-02"), flat("2026-11-03")])
        before = (out_dir / "AAA.csv.gz").read_bytes()
        fake = FakeTiingo({"2026-11-03": [flat("2026-11-03")]})                      # same placeholder again, nothing new
        text, _ = run_tiingo(out_dir, ["AAA"], fake, update=True)
        assert "done=0 skipped=1" in text and (out_dir / "AAA.csv.gz").read_bytes() == before


def test_an_old_flat_bar_inside_the_history_is_not_refetched():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)
        stored(out_dir, "AAA", [flat("2014-08-15"), bar("2014-08-18")])
        fake = FakeTiingo({"2014-08-19": [bar("2014-08-19")]})
        run_tiingo(out_dir, ["AAA"], fake, update=True, end="2014-08-19")
        assert [r["start"] for r in fake.requests] == ["2014-08-19"]


# ---- failures
def test_tiingo_quota_429_waits_fifteen_minutes_and_retries():
    sleeps = []
    answers = [HttpError(429, "u", "hourly request allocation"), HttpError(429, "u", ""), json.dumps([bar("2026-11-03", tz=True)]).encode()]

    def get(url, **kwargs):
        item = answers.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    with mock.patch.dict(os.environ, {"TIINGO_API_KEY": KEY}), mock.patch.object(prices_tiingo, "http_get", get), \
            mock.patch.object(prices_tiingo.time, "sleep", sleeps.append), contextlib.redirect_stdout(io.StringIO()):
        rows = prices_tiingo.fetch("AAA", "2026-11-03", "2026-11-04", None)
    assert sleeps == [900, 900] and rows[0]["date"] == "2026-11-03"


def test_tiingo_quota_gives_up_after_the_retry_budget_and_other_errors_do_not_wait():
    sleeps = []
    for status, waits in ((429, prices_tiingo.QUOTA_RETRIES), (403, 0)):
        sleeps.clear()
        with mock.patch.dict(os.environ, {"TIINGO_API_KEY": KEY}), \
                mock.patch.object(prices_tiingo, "http_get", fake_get(HttpError(status, "u"))), \
                mock.patch.object(prices_tiingo.time, "sleep", sleeps.append), contextlib.redirect_stdout(io.StringIO()):
            with _t.assertRaises(HttpError) as ctx:
                prices_tiingo.fetch("AAA", "2026-11-03", "2026-11-04", None)
        assert ctx.exception.status == status and len(sleeps) == waits


def test_tiingo_unusable_responses_become_http_errors_not_crashes():
    cases = {b"<html>gateway</html>": 502, b'{"detail": "Not found."}': 404, b'[{"close": 1}]': 502, b"[1, 2]": 502}
    for body, status in cases.items():
        with mock.patch.dict(os.environ, {"TIINGO_API_KEY": KEY}), mock.patch.object(prices_tiingo, "http_get", fake_get(body)):
            with _t.assertRaises(HttpError, msg=body) as ctx:
                prices_tiingo.fetch("AAA", "2026-11-03", "2026-11-04", None)
        assert ctx.exception.status == status, body


def test_tiingo_one_failing_ticker_does_not_stop_the_run_and_is_logged_without_the_key():
    with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp)

        def by_ticker(url, **kwargs):
            ticker = url.split("/daily/")[1].split("/")[0]
            if ticker == "BAD":
                raise HttpError(403, f"{url}&apikey={KEY}", f"Authorization: Token {KEY}")
            if ticker == "NET":
                raise ConnectionResetError("connection reset")
            return json.dumps([bar("2026-11-03", tz=True)]).encode()

        text, provenance = run_tiingo(out_dir, ["BAD", "NET", "OK"], by_ticker)
        assert "done=1 skipped=0 failed=2" in text and (out_dir / "OK.csv.gz").exists()
        assert not (out_dir / "BAD.csv.gz").exists() and not (out_dir / "NET.csv.gz").exists()
        failures = [p for p in provenance if p[-1].startswith("FAILED")]
        assert len(failures) == 2 and KEY not in text and KEY not in repr(provenance)


def test_tiingo_ordered_tickers_put_the_live_window_first_and_include_the_market_proxies():
    order = prices_tiingo.ordered_tickers()
    assert order[:2] == ["QCOM", "APP"] and "QQQ" in order[:8] and "SPY" in order
    assert len(order) == len(set(order)) and "NVDA" in order and "GOOGL" in order


# ================================================================== SEC submissions (offline fixtures)
def fixture_json(name):
    return json.loads((FIXTURES / name).read_text())


def test_sec_item202_rows_from_the_nvda_fixture():
    pages = {"CIK0001045810.json": fixture_json("core_submissions_nvda.json"),
             "CIK0001045810-submissions-001.json": fixture_json("core_submissions_nvda_001.json")}
    with mock.patch.object(sec_events, "cached_json", lambda name, max_age_hours: pages[name]):
        rows, company = sec_events.item202_rows(1045810, "NVDA", 12)
    assert company == "NVIDIA CORP"
    accessions = [r["accession"] for r in rows]
    # newest acceptance first: the 8-K/A (20:22:40Z) precedes the 8-K (20:21:19Z) of the same evening
    assert accessions == ["0001045810-26-000199", "0001045810-26-000200",
                          "0001045810-25-000300", "0001045810-04-000010"]
    assert [r["form"] for r in rows] == ["8-K/A", "8-K", "8-K", "8-K"]
    assert "0001045810-26-000150" not in accessions                      # an 8-K without Item 2.02 (5.02 only)
    assert "0001045810-26-000100" not in accessions                      # a 10-Q
    assert "0001045810-26-000090" not in accessions                      # Item 7.01 only
    by_acc = {r["accession"]: r for r in rows}
    assert by_acc["0001045810-26-000200"]["acceptance_utc"] == "2026-08-26T20:21:19Z"    # UTC, trailing Z
    assert by_acc["0001045810-26-000200"]["items"] == "2.02,7.01,9.01"                   # multi-item 8-K qualifies
    assert [r["acceptance_utc"][:4] for r in rows][-1] == "2004"          # the older page was merged in


def test_sec_item202_rows_ignores_a_filing_repeated_on_two_pages():
    page = fixture_json("core_submissions_nvda.json")
    older = fixture_json("core_submissions_nvda_001.json")
    for key, value in page["filings"]["recent"].items():                   # the whole recent page again as an "older" page
        older[key] = older[key] + value
    pages = {"CIK0001045810.json": page, "CIK0001045810-submissions-001.json": older}
    with mock.patch.object(sec_events, "cached_json", lambda name, max_age_hours: pages[name]):
        rows, _ = sec_events.item202_rows(1045810, "NVDA", 12)
    assert len(rows) == len({r["accession"] for r in rows}) == 4


def test_sec_acceptance_stamp_must_look_like_a_timestamp():
    assert sec_events.acceptance_to_utc("2026-08-26T20:21:19.000Z") == "2026-08-26T20:21:19Z"
    assert sec_events.acceptance_to_utc("  2026-08-26T20:21:19Z ") == "2026-08-26T20:21:19Z"
    for bad in ("", None, "2026-08-26", "garbage", "26-08-26T20:21:19"):
        assert sec_events.acceptance_to_utc(bad) == "", bad


def test_sec_columns_to_rows():
    block = {"accessionNumber": ["a", "b"], "form": ["8-K", "10-Q"]}
    assert sec_events.columns_to_rows(block) == [{"accessionNumber": "a", "form": "8-K"}, {"accessionNumber": "b", "form": "10-Q"}]
    assert sec_events.columns_to_rows({}) == []


def test_sec_cached_json_uses_fresh_files_and_refetches_stale_corrupt_or_error_pages():
    body = json.dumps({"name": "X"}).encode()
    with tempfile.TemporaryDirectory() as tmp:
        cache = Path(tmp)
        get = fake_get(body)
        with mock.patch.object(sec_events, "CACHE_DIR", cache), mock.patch.object(sec_events, "http_get", get):
            assert sec_events.cached_json("a.json", 12) == {"name": "X"} and len(get.urls) == 1
            assert sec_events.cached_json("a.json", 12) == {"name": "X"} and len(get.urls) == 1      # fresh: no request
            os.utime(cache / "a.json", (1, 1))                                                       # ancient mtime
            sec_events.cached_json("a.json", 12)
            assert len(get.urls) == 2                                                                # stale: refetched
            (cache / "a.json").write_text('{"name": "tru')                                           # corrupt but fresh
            assert sec_events.cached_json("a.json", 12) == {"name": "X"} and len(get.urls) == 3
            assert json.loads((cache / "a.json").read_text()) == {"name": "X"}
        bad = fake_get(b"<html>Request Rate Threshold Exceeded</html>")
        with mock.patch.object(sec_events, "CACHE_DIR", cache), mock.patch.object(sec_events, "http_get", bad):
            with _t.assertRaises(ValueError):
                sec_events.cached_json("b.json", 12)
        assert not (cache / "b.json").exists() and not list(cache.glob("*.tmp"))      # an error page never reaches the cache


def sec_row(cik, accession, utc, form="8-K"):
    return {k: "" for k in sec_events.FIELDS} | {"cik": str(cik), "tickers": f"T{cik}", "accession": accession,
                                                  "acceptance_utc": utc, "form": form, "items": "2.02"}


def run_sec_main(args, found_by_cik, out):
    """sec_events.main with canned results per CIK (a value that is an Exception is raised)."""
    def fake_rows(cik, tickers, max_age):
        item = found_by_cik[cik]
        if isinstance(item, Exception):
            raise item
        return item, "Co"

    with mock.patch.object(sec_events, "OUT", out), mock.patch.object(sec_events, "item202_rows", fake_rows), \
            mock.patch.object(sec_events, "universe_ciks", lambda: {1: "AAA", 2: "BBB", 3: "CCC"}), \
            mock.patch.object(sec_events, "log_provenance", lambda *a: None), contextlib.redirect_stdout(io.StringIO()):
        sec_events.main(args)
    return [(r["cik"], r["accession"]) for r in common.read_csv(out)]


def test_sec_main_partial_run_keeps_other_companies_and_a_failed_company_keeps_its_old_rows():
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "item202_filings.csv"
        common.write_csv(out, [sec_row(1, "old-1", "2025-01-01T21:00:00Z"), sec_row(2, "old-2", "2025-01-02T21:00:00Z"),
                               sec_row(3, "old-3", "2025-01-03T21:00:00Z")], sec_events.FIELDS)
        # --ciks 2: only company 2 is refreshed; 1 and 3 stay as they were
        got = run_sec_main(["--ciks", "2"], {2: [sec_row(2, "new-2", "2026-01-02T21:00:00Z")]}, out)
        assert sorted(got) == [("1", "old-1"), ("2", "new-2"), ("3", "old-3")]
        # a full run in which company 3 fails keeps its last good rows
        got = run_sec_main([], {1: [sec_row(1, "new-1", "2026-01-01T21:00:00Z")],
                                2: [sec_row(2, "new-2", "2026-01-02T21:00:00Z")], 3: RuntimeError("503 from SEC")}, out)
        assert sorted(got) == [("1", "new-1"), ("2", "new-2"), ("3", "old-3")]


def test_sec_main_never_overwrites_the_file_when_every_company_fails():
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "item202_filings.csv"
        with _t.assertRaises(SystemExit):
            run_sec_main([], {1: RuntimeError("down"), 2: RuntimeError("down"), 3: RuntimeError("down")}, out)
        assert not out.exists()


# ================================================================== live_tickers
def test_live_tickers_window_is_inclusive_and_skips_bad_rows():
    calendar = ("symbol,name,reportDate,fiscalDateEnding,estimate,currency,timeOfTheDay\n"
                "NVDA,N,2026-11-17,2026-10-31,1,USD,post-market\n"          # today + 13: outside --ahead 3
                "QCOM,Q,2026-11-04,2026-09-30,1,USD,post-market\n"           # today
                "APP,A,2026-10-28,2026-09-30,1,USD,post-market\n"            # today - 7: inside
                "MELI,M,2026-10-27,2026-09-30,1,USD,post-market\n"           # today - 8: outside
                "TEAM,T,2026-11-07,2026-09-30,1,USD,post-market\n"           # today + 3: inside
                "ZZZZ,Not in universe,2026-11-04,2026-09-30,1,USD,\n"
                "ABNB,A,,2026-09-30,1,USD,\n"                                # blank date must not crash the job
                "CSCO,C,not-a-date,2026-09-30,1,USD,\n")
    with tempfile.TemporaryDirectory() as tmp:
        config, raw = Path(tmp) / "config", Path(tmp) / "raw"
        (raw / "earnings_av").mkdir(parents=True), config.mkdir()
        (config / "universe.csv").write_text("ticker,cik\nNVDA,1\nQCOM,2\nAPP,3\nMELI,4\nTEAM,5\nABNB,6\nCSCO,7\n")
        (raw / "earnings_av" / "calendar_2026-11-04.csv").write_text(calendar)
        with mock.patch.object(live_tickers, "CONFIG", config), mock.patch.object(live_tickers, "RAW", raw):
            assert live_tickers.live_tickers(date(2026, 11, 4), 7, 3) == ["APP", "QCOM", "TEAM", "QQQ", "SPY"]
            (raw / "earnings_av" / "calendar_2026-11-04.csv").unlink()
            assert live_tickers.live_tickers(date(2026, 11, 4), 7, 3) == ["QQQ", "SPY"]      # no calendar yet


def test_live_tickers_finds_past_reporters_in_older_calendars_and_sec_filings():
    """The newest AV calendar starts at its fetch date, so last week's reporters come from older
    calendars and the SEC filings (2026-11-04: AMD, ALAB, AMGN, BKNG missed their reaction-day
    prices). A past reporter stays only until its price file has a bar after the report date."""
    head = "symbol,name,reportDate,fiscalDateEnding,estimate,currency,timeOfTheDay\n"
    filings = ("cik,tickers,company,accession,form,filing_date,report_date,acceptance_utc,items\n"
               "2,AMD,A,a1,8-K,2026-11-03,2026-11-03,2026-11-03T21:05:00Z,2.02\n"     # needs Nov 4
               "3,BKNG,B,b1,8-K,2026-11-03,2026-11-03,2026-11-03T21:03:00Z,2.02\n"    # has Nov 4 already
               "4,GOOGL,G,g1,8-K,2026-11-02,2026-11-02,2026-11-02T21:00:00Z,2.02\n"   # one CIK, two tickers
               "5,OLD,O,o1,8-K,2026-10-01,2026-10-01,2026-10-01T21:00:00Z,2.02\n"     # outside --back
               "x,BAD,B,x1,8-K,not-a-date,,,2.02\n")
    with tempfile.TemporaryDirectory() as tmp:
        config, raw = Path(tmp) / "config", Path(tmp) / "raw"
        for d in (raw / "earnings_av", raw / "sec", raw / "prices" / "tiingo", config):
            d.mkdir(parents=True)
        (config / "universe.csv").write_text("ticker,cik\nAPP,1\nAMD,2\nBKNG,3\nGOOG,4\nGOOGL,4\nOLD,5\nTEAM,6\n")
        (raw / "earnings_av" / "calendar_2026-10-27.csv").write_text(head + "APP,A,2026-10-29,2026-09-30,1,USD,post-market\n")
        (raw / "earnings_av" / "calendar_2026-11-03.csv").write_text(head + "TEAM,T,2026-11-05,2026-09-30,1,USD,post-market\n")
        (raw / "sec" / "item202_filings.csv").write_text(filings)
        for t, last in (("AMD", "2026-11-03"), ("BKNG", "2026-11-04"), ("APP", "2026-10-29"), ("TEAM", "2026-11-04")):
            with gzip.open(raw / "prices" / "tiingo" / f"{t}.csv.gz", "wt") as fh:
                fh.write(f"date,close\n2026-10-01,1\n{last},1\n")
        with mock.patch.object(live_tickers, "CONFIG", config), mock.patch.object(live_tickers, "RAW", raw):
            # APP (old calendar, file ends on its report date), AMD, GOOG+GOOGL (no price file),
            # TEAM (upcoming: always); not BKNG (has its reaction day) nor OLD (outside the window).
            assert live_tickers.live_tickers(date(2026, 11, 4), 7, 3) == ["AMD", "APP", "GOOG", "GOOGL", "TEAM",
                                                                         "QQQ", "SPY"]


# ================================================================== policy: stdlib only, documented
COLLECTOR_FILES = sorted((ROOT / "collectors").glob("*.py"))
MINE = ["common", "options_snapshot", "prices_tiingo", "sec_events", "av_earnings", "live_tickers"]


def test_collectors_import_only_the_standard_library():
    """The scheduled jobs install nothing: a third-party import would break them (and the 3.16 canary)."""
    assert COLLECTOR_FILES
    for path in COLLECTOR_FILES:
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else \
                [node.module] if isinstance(node, ast.ImportFrom) and node.level == 0 and node.module else []
            for name in names:
                assert name.split(".")[0] in sys.stdlib_module_names, f"{path.name} imports {name}"


def test_modules_and_public_functions_of_the_core_collectors_have_docstrings():
    for stem in MINE:
        tree = ast.parse((ROOT / "collectors" / f"{stem}.py").read_text(encoding="utf-8"))
        assert ast.get_docstring(tree), f"{stem}: module docstring"
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.ClassDef)) and not node.name.startswith("_"):
                assert ast.get_docstring(node), f"{stem}.{node.name} has no docstring"
