"""Text features from each earnings press release (EX-99.1 of the Item 2.02 8-K).

Why: the plan has a "prior-quarter AI-keyword rate" feature (PLAN_DETAILS section 4).
This collector measures, for every Item 2.02 filing in data/raw/sec/item202_filings.csv,
how often the company's own earnings press release uses AI vocabulary and how long the
release is. src/features.py then joins the PREVIOUS event's row onto each event.
The current quarter's text is ex-post information (the release is published at the
event), so it must never be a predictor for its own event (EDGE_CASES D.23); this
module only produces per-filing numbers and leaves that join to the feature builder.

Where the text comes from (stdlib only, so it runs in GitHub Actions without installs)
  1. Fetch the filing index page
       https://www.sec.gov/Archives/edgar/data/{cik}/{accession without dashes}/{accession}-index.htm
     and read its "Document Format Files" table (Seq, Description, Document, Type, Size)
     with html.parser.
  2. Pick the exhibit, in this order, and record which in `doc_type`:
       a) the first document of Type EX-99.1 (also EX-99.01),
       b) else the lowest-numbered document whose Type starts with EX-99 (a bare
          EX-99 first, then EX-99.2, EX-99.3, ...; page order breaks ties),
       c) else the primary document, if its description says "press release" /
          "earnings release" / "news release" (then `doc_type` is the primary type, 8-K),
       d) else the filing has no usable exhibit: status `no_exhibit`.
     Only .htm / .html / .txt documents are candidates (PDFs and images are skipped).
     Known limit: when a filer's EX-99.1 is a slide deck and the press release is
     EX-99.2, we still read EX-99.1 (the spec's rule); `doc_type` shows what we read.
  3. Fetch it, strip tags, scripts, styles and the <title>, unescape entities, normalise
     whitespace.
     Raw index pages and exhibits are cached gzipped under data/cache/press/ (git-ignored,
     restored between Actions runs), so a re-run never downloads the same page twice.
     An exhibit is cached only after it has passed the checks (not empty, not an SEC
     block page, at least MIN_WORDS words), so an interstitial served with HTTP 200 can
     never be kept as if it were the release; a genuine cover page is simply downloaded
     again on each run, which is cheap because there are few.

How terms are counted (count_terms; every regex is whole-word)
  * artificial intelligence : case-insensitive; a space or hyphen between the words.
  * ai       : the standalone UPPERCASE token "AI", case-sensitive. A word boundary on
               both sides means "AI-powered", "AI's", "(AI)", "AI/ML" count while
               "Aid", "said", "mail", "Ai" (a name) and "AIM" do not. "GenAI", "genAI"
               and "GENAI" also count because that spelling has no other meaning.
  * generative : case-insensitive "generative".
  * gpu      : "GPU" and "GPUs", case-sensitive ("vGPU" is not counted).
  * data center : case-insensitive; "data center(s)", "data-center", "datacenter(s)" and
               the British "data centre(s)".
  * machine learning : case-insensitive; space or hyphen between the words.
  `ai_terms_total` is the sum of the six counts, so it counts MENTIONS, not distinct
  ideas: "artificial intelligence (AI)" adds 2. `ai_rate_per_1k` is
  ai_terms_total / n_words * 1000, which lets short and long releases be compared.
  `n_words` counts whitespace-separated tokens that contain a letter or digit, so
  stray bullets, dashes and table borders are not words (table cells with numbers are).
  Not counted: "A.I." with dots and "Ai" in title case.

Output: data/processed/press_text_features.csv (committed to git), one row per filing:
  cik, accession, form, acceptance_utc, doc_name, doc_type, doc_url, n_words,
  term_artificial_intelligence, term_ai, term_generative, term_gpu, term_data_center,
  term_machine_learning, ai_terms_total, ai_rate_per_1k, status, fetched_at_utc
`status` is ok | no_exhibit | too_short | http_<code> | error. Rows that are not ok have
blank count columns. `too_short` means the chosen document has fewer than MIN_WORDS (100)
words: a cover page or a "see the attached PDF" wrapper, not the release. Counting it
would turn "we read the wrong file" into a silent AI rate of 0 (or an inflated one), so
it stays out of the features (src/features.py only uses status ok rows). The shortest
real release in the first 25-filing trial had 1,532 words. `fetched_at_utc` is when the
exhibit was downloaded (the cache file's time when it was served from the cache), or the
attempt time for failed rows.

Resumable: rows with status ok (and at least MIN_WORDS words) are kept and never
refetched; every other filing is retried (its index page comes from the cache). Progress
is written every 200 filings (atomic replace), so Ctrl-C or a crash keeps partial work.
One failing filing never stops the run; only a long streak of
consecutive hard failures (blocked or rate-limited by the SEC; a streak of too_short
pages counts too, since a block page served with HTTP 200 looks like that) stops it
early, so we do not hammer the server, and the progress made so far is saved. The run also stops by
itself after --max-minutes (default 150): a GitHub Actions job killed by its 180-minute
timeout skips the commit and cache-save steps and would lose everything, whereas a
self-stopped run exits normally and the next dispatch continues. To recompute the counts
after changing a term pattern, delete the output CSV: the cached raw pages make that free.
Fair access (EDGE_CASES G.37): RateLimiter(0.15) spaces requests >= 0.15 s apart (at most
~6-7 per second, the SEC limit is 10); requests are sequential, so the real rate is lower
and depends on the SEC's latency. Declared SEC_USER_AGENT. Pending filings are processed
newest first.

Run:  python -m collectors.press_text [--limit N] [--ciks 1045810 ...] [--since 2019]
                                      [--max-minutes 150] [--save-every 200]
                                      [--max-consecutive-failures 30]
"""
from __future__ import annotations

import argparse
import gzip
import os
import re
import time
import zlib
from collections import Counter
from dataclasses import dataclass
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Callable, Iterable
from urllib.parse import parse_qs, unquote, urljoin, urlparse

from .common import (CACHE, DATA, RAW, UTC, HttpError, RateLimiter, SEC_USER_AGENT,
                     http_get, log_provenance, read_csv, utc_stamp, write_csv)

FILINGS = RAW / "sec" / "item202_filings.csv"
OUT = DATA / "processed" / "press_text_features.csv"
CACHE_DIR = CACHE / "press"
ARCHIVES = "https://www.sec.gov/Archives/edgar/data"

# term column -> whole-word regex (see the module docstring for the reasoning)
TERM_PATTERNS: dict[str, re.Pattern[str]] = {
    "term_artificial_intelligence": re.compile(r"\bartificial[\s-]+intelligence\b", re.I),
    # Case-sensitive on purpose (no re.I): only the uppercase token counts, so "Ai", "aid" and
    # "mail" do not match. The optional prefix also admits GenAI, genAI and GENAI; \b on both
    # sides still lets "AI-powered", "AI's" and "(AI)" through.
    "term_ai": re.compile(r"\b(?:[Gg]en|GEN)?AI\b"),
    "term_generative": re.compile(r"\bgenerative\b", re.I),
    # Case-sensitive; the \b before the G keeps "vGPU" out.
    "term_gpu": re.compile(r"\bGPUs?\b"),
    # [\s-]* is zero or more separators, so "datacenter" counts as well as "data center" and
    # "data-center"; cent(?:er|re)s? covers the British spelling and the plural.
    "term_data_center": re.compile(r"\bdata[\s-]*cent(?:er|re)s?\b", re.I),
    "term_machine_learning": re.compile(r"\bmachine[\s-]+learning\b", re.I),
}
TERM_COLUMNS = list(TERM_PATTERNS)
FIELDS = (["cik", "accession", "form", "acceptance_utc", "doc_name", "doc_type", "doc_url",
           "n_words"] + TERM_COLUMNS
          + ["ai_terms_total", "ai_rate_per_1k", "status", "fetched_at_utc"])

MIN_WORDS = 100                 # a real earnings release is far longer; fewer words = wrapper page
_limiter = RateLimiter(0.15)    # ~6-7 requests/s, under the SEC's 10/s ceiling


# ============================================================ text -> numbers (pure)
# A letter or digit: \w minus the underscore, so a run of "_" (a table border) is not a word.
_HAS_ALNUM = re.compile(r"[^\W_]")
_INVISIBLE = re.compile("[\\u200b\\u200c\\u200d\\u2060\\ufeff\\u00ad]")  # zero-width + soft hyphen
_HYPHENS = re.compile("[\\u2010\\u2011]")    # typographic and non-breaking hyphen (Word writes U+2011)
# For str patterns \s also matches non-breaking spaces and other Unicode whitespace.
_SPACES = re.compile(r"\s+")


def normalise_text(text: str) -> str:
    """Drop zero-width characters, turn the typographic hyphens U+2010/U+2011 into a
    plain "-", and collapse every run of whitespace (including non-breaking spaces and
    newlines) to one space. A phrase split across lines such as "data\\ncenter" is then
    still one phrase, and "machine\\u2011learning" (a non-breaking hyphen, common in
    Word-made releases) is still matched by the "[\\s-]" in the term patterns."""
    return _SPACES.sub(" ", _HYPHENS.sub("-", _INVISIBLE.sub("", text))).strip()


def count_words(text: str) -> int:
    """Number of whitespace-separated tokens that contain a letter or digit."""
    return sum(1 for token in text.split() if _HAS_ALNUM.search(token))


def count_terms(text: str) -> dict:
    """Word count, AI-keyword counts and the AI-keyword rate of one document's text.

    Pure function: returns a dict with n_words, the six term_* counts, ai_terms_total
    (their sum) and ai_rate_per_1k = ai_terms_total / n_words * 1000, which is None
    when the text has no words. The rate divides by length because longer releases
    contain more of everything; per-1,000-words makes releases comparable.
    """
    text = normalise_text(text)
    counts = {col: len(pattern.findall(text)) for col, pattern in TERM_PATTERNS.items()}
    n_words = count_words(text)
    total = sum(counts.values())
    return {
        "n_words": n_words,
        **counts,
        "ai_terms_total": total,
        "ai_rate_per_1k": round(total / n_words * 1000, 6) if n_words else None,
    }


# ====================================================== html / plain text -> text
_SKIP_TAGS = {"script", "style", "title", "ix:header"}   # never prose (ix:header = hidden XBRL)
# Tags that end a word: the text on each side must not be glued together. Inline tags
# (b, i, span, font, a) are NOT here because they can split a word mid-way.
_BREAK_TAGS = {"p", "div", "br", "tr", "td", "th", "li", "ul", "ol", "table", "hr",
               "h1", "h2", "h3", "h4", "h5", "h6", "sup", "sub", "blockquote", "pre",
               "dt", "dd", "center", "caption"}
# An opening tag that only an HTML page contains; document_text uses it to tell an HTML exhibit
# saved as .txt from real plain text.
_LOOKS_HTML = re.compile(r"<\s*(?:html|body|table|div|p|br|font|span)\b", re.I)


class _TextExtractor(HTMLParser):
    """Collects the visible text of an HTML page, skipping scripts, styles, the <title>
    and hidden XBRL headers. HTMLParser(convert_charrefs=True) already unescapes &amp;, &nbsp;,
    &#8217; and the like inside text."""

    def __init__(self) -> None:
        """`parts` collects the text and the spaces inserted at block tags. `_skip` is a depth
        counter, not a flag: text is dropped while it is above zero, so nested skipped elements
        close correctly."""
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag: str, attrs) -> None:
        """Enter a skipped element, or put a space where a block-level tag begins so the text on
        either side is not glued into one word."""
        if tag in _SKIP_TAGS:
            self._skip += 1
        elif tag in _BREAK_TAGS:
            self.parts.append(" ")

    def handle_endtag(self, tag: str) -> None:
        """Leave a skipped element (never below zero, so a stray end tag cannot cancel the next
        skipped element) or put a space where a block-level tag ends."""
        if tag in _SKIP_TAGS:
            self._skip = max(0, self._skip - 1)
        elif tag in _BREAK_TAGS:
            self.parts.append(" ")

    def handle_data(self, data: str) -> None:
        """Keep text that lies outside every skipped element."""
        if not self._skip:
            self.parts.append(data)


def html_to_text(markup: str) -> str:
    """Visible text of an HTML document: tags, scripts, styles and comments removed,
    entities unescaped, whitespace normalised."""
    parser = _TextExtractor()
    parser.feed(markup)
    parser.close()
    return normalise_text("".join(parser.parts))


def decode_bytes(raw: bytes) -> str:
    """UTF-8 if valid, else Windows-1252 (old filings use curly quotes as byte 0x92)."""
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("cp1252", errors="replace")


def document_text(raw: bytes, name: str = "") -> str:
    """Clean text of a fetched exhibit. 2004-2008 exhibits are often plain .txt; those
    are only whitespace-normalised unless they actually contain HTML-like markup."""
    text = decode_bytes(raw)
    # A heuristic: only the first 20,000 characters are searched for markup.
    if name.lower().endswith(".txt") and not _LOOKS_HTML.search(text[:20000]):
        return normalise_text(text)
    return html_to_text(text)


# ================================================== filing index page -> exhibit
@dataclass(frozen=True)
class Doc:
    """One row of the index page's document table."""
    name: str          # file name, e.g. q3fy26pr.htm
    url: str           # absolute https://www.sec.gov/Archives/... URL
    type: str          # EDGAR document type, e.g. EX-99.1, 8-K
    description: str = ""


def index_url(cik: int | str, accession: str) -> str:
    """URL of a filing's index page (accession like 0001045810-26-000123)."""
    return f"{ARCHIVES}/{int(cik)}/{accession.replace('-', '')}/{accession}-index.htm"


class _TableParser(HTMLParser):
    """Collects every <table> as rows of cells {th, text, href}. A new <td>/<tr> closes
    the previous one, so pages that omit end tags still parse."""

    def __init__(self) -> None:
        """`tables` is a list of tables, each a list of rows, each a list of cells. `_rows`,
        `_row` and `_cell` point at the table, row and cell being filled (None outside one)."""
        super().__init__(convert_charrefs=True)
        self.tables: list[list[list[dict]]] = []
        self._rows: list[list[dict]] | None = None
        self._row: list[dict] | None = None
        self._cell: dict | None = None

    def handle_starttag(self, tag: str, attrs) -> None:
        """Open a table, row or cell; the first link inside a cell is kept as its href."""
        if tag == "table":
            self._rows = []
            self.tables.append(self._rows)
            self._row = self._cell = None
        elif tag == "tr" and self._rows is not None:
            self._row = []
            self._rows.append(self._row)
            self._cell = None
        elif tag in ("td", "th") and self._row is not None:
            self._cell = {"th": tag == "th", "text": [], "href": ""}
            self._row.append(self._cell)
        elif tag == "a" and self._cell is not None and not self._cell["href"]:
            self._cell["href"] = dict(attrs).get("href") or ""

    def handle_endtag(self, tag: str) -> None:
        """Close a cell, row or table; closing one also closes everything inside it."""
        if tag in ("td", "th"):
            self._cell = None
        elif tag == "tr":
            self._row = self._cell = None
        elif tag == "table":
            self._rows = self._row = self._cell = None

    def handle_data(self, data: str) -> None:
        """Collect text only while inside a cell; text between cells is ignored."""
        if self._cell is not None:
            self._cell["text"].append(data)


def _cell_text(cell: dict) -> str:
    """Visible text of one table cell, whitespace-normalised."""
    return normalise_text("".join(cell["text"]))


def _resolve(href: str, base_url: str) -> str:
    """Absolute URL of a document link. Inline-XBRL documents are linked through the
    viewer (/ix?doc=/Archives/...); the real file is the `doc` parameter."""
    url = urljoin(base_url, href.strip())
    inner = parse_qs(urlparse(url).query).get("doc")
    return urljoin(base_url, inner[0]) if inner else url


# Column order of the "Document Format Files" table, used for a table without a header row.
_DEFAULT_COLUMNS = {"seq": 0, "description": 1, "document": 2, "type": 3, "size": 4}


def parse_index(markup: str, base_url: str) -> list[Doc]:
    """Documents listed in a filing index page, in page order.

    Reads the table whose header row names Document and Type columns (the "Document
    Format Files" table; the "Data Files" table with XBRL parts parses the same way
    and is harmless). Rows without a link (the blank "Complete submission text file"
    type) and links that leave www.sec.gov are skipped.
    """
    parser = _TableParser()
    parser.feed(markup)
    parser.close()
    host = urlparse(base_url).netloc
    docs: list[Doc] = []
    for rows in parser.tables:
        columns: dict[str, int] | None = None
        for cells in rows:
            # A row made only of <th> cells is the header: it says which column holds what.
            if cells and all(c["th"] for c in cells):
                columns = {_cell_text(c).lower(): i for i, c in enumerate(cells)}
                continue
            # With no header row, fall back to the standard column order for rows wide enough.
            cols = columns if columns is not None else (_DEFAULT_COLUMNS if len(cells) >= 4 else None)
            if not cols or "document" not in cols or "type" not in cols:
                continue
            if max(cols["document"], cols["type"]) >= len(cells) or not cells[cols["document"]]["href"]:
                continue
            url = _resolve(cells[cols["document"]]["href"], base_url)
            parts = urlparse(url)
            if parts.netloc != host:
                continue
            description = (_cell_text(cells[cols["description"]])
                           if cols.get("description", len(cells)) < len(cells) else "")
            docs.append(Doc(name=unquote(parts.path.rsplit("/", 1)[-1]), url=url,
                            type=_cell_text(cells[cols["type"]]), description=description))
    return docs


_READABLE = (".htm", ".html", ".txt")
# EX-99, EX99, EX-99.1, EX-99.01 ...: matched against the type with spaces removed and in upper
# case. Group 1 is the exhibit number without leading zeros; it is absent for a bare EX-99.
_EX99 = re.compile(r"^EX-?99(?:\.0*(\d+))?")
# "press release", "earnings release" or "news release", with any whitespace between the words.
_PRESS = re.compile(r"press\s+release|(?:earnings|news)\s+release", re.I)


def _exhibit_number(doc_type: str) -> int | None:
    """99.1 -> 1, 99.01 -> 1, bare EX-99 -> 0, anything that is not EX-99* -> None."""
    # Spaces are removed first, so "EX 99.1" reads as EX99.1, which the pattern accepts.
    match = _EX99.match(re.sub(r"\s+", "", doc_type).upper())
    if not match:
        return None
    return int(match.group(1)) if match.group(1) else 0


def choose_exhibit(docs: Iterable[Doc], primary_doc: str = "",
                   primary_description: str = "") -> Doc | None:
    """Pick the document that holds the press release (rules in the module docstring):
    the EX-99.1, else the lowest-numbered EX-99* (bare EX-99, then EX-99.2, ...; page
    order breaks ties), else the primary document if it is described as a press
    release, else None. Non-text files (PDF, images) are never chosen."""
    readable = [d for d in docs if d.name.lower().endswith(_READABLE)]
    # (exhibit number, page position, document): the position breaks ties between equal numbers.
    exhibits = [(_exhibit_number(d.type), i, d) for i, d in enumerate(readable)]
    exhibits = [e for e in exhibits if e[0] is not None]
    for number, _, doc in exhibits:
        if number == 1:
            return doc
    if exhibits:
        return min(exhibits, key=lambda e: (e[0], e[1]))[2]
    primary = next((d for d in readable if d.name == primary_doc), None)
    if primary and _PRESS.search(f"{primary.description} {primary_description}"):
        return primary
    return None


# ============================================================ fetching and caching
def sec_fetch(url: str) -> bytes:
    """Download one SEC page politely (declared User-Agent, rate limited, retried)."""
    return http_get(url, user_agent=SEC_USER_AGENT, limiter=_limiter)


def _safe(name: str) -> str:
    """File name with every character outside A-Z a-z 0-9 . _ - replaced by "_", so a
    document name from a web page can never address another directory."""
    return re.sub(r"[^A-Za-z0-9._-]", "_", name)


def _read_cache(path: Path) -> tuple[bytes, str] | None:
    """(bytes, time stored) of a cache file, or None if absent or corrupt (a corrupt
    file, e.g. cut off by a killed job, is deleted so it is fetched again)."""
    if not path.exists():
        return None
    try:
        body = gzip.decompress(path.read_bytes())
    # A gzip file cut off by a killed job raises EOFError, a damaged one OSError (BadGzipFile) or
    # zlib.error: all mean "not a usable cache file".
    except (OSError, EOFError, zlib.error):
        path.unlink(missing_ok=True)
        return None
    return body, utc_stamp(datetime.fromtimestamp(path.stat().st_mtime, UTC))


def _write_cache(path: Path, body: bytes) -> None:
    """Store a downloaded page gzipped; written under a temporary name and moved into
    place, so a killed job never leaves a half-written file that looks like a page."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(gzip.compress(body, compresslevel=6))
    os.replace(tmp, path)


def get_documents(filing: dict, fetch: Callable[[str], bytes], cache_dir: Path) -> list[Doc]:
    """The filing's document table, from the cache or the SEC. A page without a
    document table (e.g. an error page served with HTTP 200) is not cached."""
    accession = filing["accession"]
    url = index_url(filing["cik"], accession)
    path = cache_dir / "index" / f"{accession}.html.gz"
    cached = _read_cache(path)
    body = cached[0] if cached else fetch(url)
    docs = parse_index(decode_bytes(body), url)
    if not docs:
        raise ValueError("index page has no document table")
    if not cached:
        _write_cache(path, body)
    return docs


# The SEC's throttle / "undeclared automated tool" page is small. If it ever arrives with
# HTTP 200 it must not be stored as the press release (it would become a permanent,
# silent "ok" row with ~30 words and no AI terms), so exhibits are checked for it.
_BLOCK_PAGE = re.compile(rb"Request Rate Threshold Exceeded|Undeclared Automated Tool", re.I)
_BLOCK_PAGE_MAX_BYTES = 20_000


def exhibit_cache_path(filing: dict, doc: Doc, cache_dir: Path) -> Path:
    """Where the raw bytes of one exhibit are cached."""
    return cache_dir / "doc" / f"{filing['accession']}__{_safe(doc.name)}.gz"


def get_exhibit(filing: dict, doc: Doc, fetch: Callable[[str], bytes],
                cache_dir: Path) -> tuple[bytes, str]:
    """(raw exhibit bytes, UTC time it was downloaded), from the cache or the SEC.
    An empty document or an SEC block page is an error. Nothing is written to the cache
    here: process_filing stores the page only once it has passed the length check, so an
    unrecognised interstitial served with HTTP 200 can never be cached and then reused
    for ever as if it were the press release."""
    cached = _read_cache(exhibit_cache_path(filing, doc, cache_dir))
    if cached:
        return cached
    body = fetch(doc.url)
    if not body.strip():
        raise ValueError("empty document")
    if len(body) < _BLOCK_PAGE_MAX_BYTES and _BLOCK_PAGE.search(body):
        raise ValueError("SEC rate-limit page instead of the document")
    return body, utc_stamp()


# ================================================================== one filing
def process_filing(filing: dict, fetch: Callable[[str], bytes] = sec_fetch,
                   cache_dir: Path = CACHE_DIR) -> tuple[dict, str]:
    """Features of one filing. Never raises: any failure becomes the row's status.

    Returns (row for the output CSV, note). The note is a human-readable reason for
    non-ok rows (printed to the run log; the CSV keeps only the status).
    """
    row = {col: "" for col in FIELDS}
    # status starts as "error": a path that returns or raises without setting one stays an error.
    row.update(cik=int(filing["cik"]), accession=filing["accession"], form=filing["form"],
               acceptance_utc=filing["acceptance_utc"], status="error",
               fetched_at_utc=utc_stamp())
    note = ""
    try:
        docs = get_documents(filing, fetch, cache_dir)
        doc = choose_exhibit(docs, filing.get("primary_doc", ""),
                             filing.get("primary_doc_description", ""))
        if doc is None:
            row["status"] = "no_exhibit"
            return row, "no EX-99.x and the primary document is not a press release"
        row.update(doc_name=doc.name, doc_type=doc.type, doc_url=doc.url)
        body, fetched_at = get_exhibit(filing, doc, fetch, cache_dir)
        counts = count_terms(document_text(body, doc.name))
        if counts["n_words"] == 0:
            return row, f"{doc.name}: no readable words"          # status stays "error"
        if counts["n_words"] < MIN_WORDS:
            row["status"] = "too_short"
            return row, f"{doc.name}: only {counts['n_words']} words, a cover page and not the release"
        path = exhibit_cache_path(filing, doc, cache_dir)
        if not path.exists():                       # a validated release, safe to keep
            _write_cache(path, body)
        row.update(counts, status="ok", fetched_at_utc=fetched_at)
    except HttpError as err:
        row["status"] = f"http_{err.status}"
        note = "HTTP 404" if err.status == 404 else str(err)   # other codes: keep the server's reason
    except Exception as err:  # noqa: BLE001 - one bad filing must not stop the run
        row["status"] = "error"
        note = f"{type(err).__name__}: {err}"
    return row, note[:200]


# ============================================================ resumable batch run
def load_existing(path: Path) -> dict[str, dict]:
    """Rows already in the output file, keyed by accession (empty if there is none)."""
    if not path.exists():
        return {}
    return {r["accession"]: r for r in read_csv(path)}


def needs_fetch(existing_row: dict | None) -> bool:
    """Resume rule: a row is final only if its status is ok and it has at least
    MIN_WORDS words; everything else is retried. The length test also re-checks ok rows
    written before the too_short rule existed (their pages are usually still in the cache,
    so this costs little)."""
    if existing_row is None or existing_row.get("status") != "ok":
        return True
    return int(existing_row.get("n_words") or 0) < MIN_WORDS


def pending_filings(filings: Iterable[dict], existing: dict[str, dict], *,
                    ciks: Iterable[int] | None = None, since: int | None = None,
                    limit: int | None = None) -> list[dict]:
    """Filings still to process, newest first (so a cut-short run covers the recent
    years the model uses most). Applies --ciks, --since (acceptance year) and --limit,
    drops duplicate accessions and skips rows that are already ok."""
    wanted = {int(c) for c in ciks} if ciks else None
    seen: set[str] = set()
    todo = []
    for f in filings:
        acc = f.get("accession", "")
        if not acc or acc in seen or not f.get("cik"):
            continue
        seen.add(acc)
        if wanted is not None and int(f["cik"]) not in wanted:
            continue
        # A filing without an acceptance time ("") counts as year 0, so --since leaves it out.
        if since is not None and int(f["acceptance_utc"][:4] or 0) < since:
            continue
        if needs_fetch(existing.get(acc)):
            todo.append(f)
    todo.sort(key=lambda f: (f["acceptance_utc"], f["accession"]), reverse=True)
    return todo[:limit] if limit is not None else todo


def save_rows(path: Path, rows: dict[str, dict]) -> int:
    """Write all rows, sorted by CIK then time, so the committed file is stable between
    runs. write_csv writes to a temp file and atomically replaces the target, so a kill
    in the middle of a save cannot leave a half-written CSV."""
    ordered = sorted(rows.values(), key=lambda r: (int(r["cik"]), r["acceptance_utc"], r["accession"]))
    return write_csv(path, ordered, FIELDS)


# Outcomes that say nothing about the SEC's health. too_short is deliberately NOT here: one
# cover page is normal data, but 30 in a row means pages are being replaced by a block page.
_NOT_HARD_FAILURES = ("ok", "no_exhibit", "http_404")


def run(filings: list[dict], *, out_path: Path = OUT, cache_dir: Path = CACHE_DIR,
        fetch: Callable[[str], bytes] = sec_fetch, ciks: Iterable[int] | None = None,
        since: int | None = None, limit: int | None = None, save_every: int = 200,
        max_consecutive_failures: int = 30, progress_every: int = 50,
        max_minutes: float | None = None,
        clock: Callable[[], float] = time.monotonic) -> dict:
    """Process every pending filing, saving progress as it goes.

    Returns {"total_rows", "attempted", "kept_ok", "stopped_early", "stop_reason",
    "statuses"}; stop_reason is "" for a normal finish. The run stops early, saved and
    resumable, in two cases:
      * `max_consecutive_failures` hard failures in a row (anything but ok, no_exhibit
        or a plain 404) mean the SEC is blocking or throttling us, so we stop instead
        of sending thousands of doomed requests ("repeated failures");
      * `max_minutes` of wall-clock time have passed ("time budget"). A GitHub Actions
        job that hits its hard timeout is cancelled before the commit and cache-save
        steps, which would throw away everything it fetched; stopping on our own keeps
        the work, and the next run continues where this one stopped.
    """
    results = load_existing(out_path)
    todo = pending_filings(filings, results, ciks=ciks, since=since, limit=limit)
    kept_ok = sum(1 for r in results.values() if not needs_fetch(r))
    print(f"{len(filings)} filings in input, {kept_ok} already ok, {len(todo)} to fetch")
    statuses: Counter[str] = Counter()
    streak = 0
    stop_reason = ""
    started = clock()
    try:
        for i, filing in enumerate(todo, 1):
            if max_minutes is not None and (clock() - started) / 60 >= max_minutes:
                stop_reason = "time budget"
                print(f"STOPPING EARLY: the {max_minutes:g}-minute time budget is used up after "
                      f"{i - 1} of {len(todo)} filings. Progress is saved; re-run to resume.")
                break
            row, note = process_filing(filing, fetch, cache_dir)
            results[row["accession"]] = row
            statuses[row["status"]] += 1
            if row["status"] != "ok":
                print(f"  ! {row['accession']} {row['status']}: {note}")
            streak = streak + 1 if row["status"] not in _NOT_HARD_FAILURES else 0
            if i % save_every == 0:
                save_rows(out_path, results)
            if i % progress_every == 0 or i == len(todo):
                rate = i / max(clock() - started, 1e-9)
                eta_min = (len(todo) - i) / rate / 60
                tally = " ".join(f"{k}={v}" for k, v in sorted(statuses.items()))
                print(f"[{i:>5}/{len(todo)}] {tally} | {rate:.1f} filings/s | eta {eta_min:.0f} min",
                      flush=True)
            if streak >= max_consecutive_failures:
                stop_reason = "repeated failures"
                print(f"STOPPING EARLY: {streak} hard failures in a row (SEC blocking or "
                      f"rate-limiting?). Progress is saved; re-run to resume.")
                break
    finally:
        total = save_rows(out_path, results)   # also runs on Ctrl-C or an unexpected crash
    return {"total_rows": total, "attempted": sum(statuses.values()), "kept_ok": kept_ok,
            "stopped_early": bool(stop_reason), "stop_reason": stop_reason,
            "statuses": dict(statuses)}


def main(argv: list[str] | None = None) -> None:
    """Command-line entry point: read the Item 2.02 filing list, fetch and score every
    filing that is not yet ok, write data/processed/press_text_features.csv and add one
    line to the provenance log. Exits normally (code 0) even when the run stops early,
    so the Actions workflow still commits the partial CSV; the log and the provenance
    notes say STOPPED EARLY in that case."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--limit", type=int, help="process at most N pending filings (newest first)")
    parser.add_argument("--ciks", nargs="*", type=int, help="only these CIKs (default: all)")
    parser.add_argument("--since", type=int, metavar="YYYY",
                        help="only filings accepted in this year or later (default: all)")
    parser.add_argument("--save-every", type=int, default=200)
    parser.add_argument("--max-consecutive-failures", type=int, default=30)
    parser.add_argument("--max-minutes", type=float, default=150.0,
                        help="stop (saved, resumable) after this many minutes so the 180-minute "
                             "Actions job can still commit; 0 = no limit (default: 150)")
    args = parser.parse_args(argv)

    filings = read_csv(FILINGS)
    stats = run(filings, out_path=OUT, cache_dir=CACHE_DIR, fetch=sec_fetch,
                ciks=args.ciks, since=args.since, limit=args.limit,
                save_every=args.save_every,
                max_consecutive_failures=args.max_consecutive_failures,
                max_minutes=args.max_minutes if args.max_minutes > 0 else None)
    rows = read_csv(OUT)
    final = Counter(r["status"] for r in rows)
    notes = (f"{len(filings)} Item 2.02 filings in input; attempted {stats['attempted']} this run "
             f"({stats['kept_ok']} already ok); statuses now: "
             + ", ".join(f"{k}={v}" for k, v in sorted(final.items()))
             + (f"; STOPPED EARLY ({stats['stop_reason']})" if stats["stopped_early"] else ""))
    log_provenance("press_text_features", "SEC EDGAR filing index + EX-99.1 press releases",
                   stats["total_rows"], OUT, notes)
    print(f"wrote {stats['total_rows']} rows -> {OUT}\n{notes}")


if __name__ == "__main__":
    main()
