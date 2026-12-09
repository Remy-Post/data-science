"""Tests for collectors/press_text.py (press-release text features). No network.

Covered: exhibit selection from an EDGAR filing index page, HTML stripping, AI-keyword
counting edge cases (AI vs "Aid", "AI-driven", "data centers", case), the per-1,000-word
rate, per-filing status handling (ok / no_exhibit / http_<code> / error), the on-disk
cache, and the resumable batch logic (ok rows kept, other rows retried, partial saves).
The SEC is replaced by `FakeSEC`, an in-memory URL -> bytes map built from fixtures.
The review pass added: typographic hyphens, SEC block pages served with HTTP 200, real
EDGAR header markup, EX-99.10 vs EX-99.1, plain-text exhibits end to end, the wall-clock
time budget (with a hand-driven fake clock) and the docstring convention. The second
review added the too_short status (cover pages must not become a silent AI rate of 0),
the stamp of cached pages, off-site `?doc=` links, and checks of the committed output CSV.
Only the standard library, pytest and `collectors` are imported: the CI job for the next
CPython runs this file with --noconftest, without pandas.
"""
from __future__ import annotations

import ast
import csv
import gzip
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:          # so plain `pytest` works as well as `python -m pytest`
    sys.path.insert(0, str(ROOT))

from collectors import press_text as pt                 # noqa: E402
from collectors.common import HttpError                 # noqa: E402

FIX = Path(__file__).parent / "fixtures"
SEC = "https://www.sec.gov/Archives/edgar/data"


def fixture(name: str) -> bytes:
    return (FIX / name).read_bytes()


# --------------------------------------------------------------------------- fakes
class FakeSEC:
    """Stands in for the SEC: maps URL -> bytes (or an exception to raise) and records
    every request, so tests can assert what was and was not downloaded."""

    def __init__(self, pages: dict[str, bytes | Exception] | None = None) -> None:
        self.pages = dict(pages or {})
        self.calls: list[str] = []

    def __call__(self, url: str) -> bytes:
        self.calls.append(url)
        page = self.pages.get(url)
        if page is None:
            raise HttpError(404, url)
        if isinstance(page, BaseException):
            raise page
        return page


def modern_filing() -> dict:
    """Filing 0001234567-26-000123, matching tests/fixtures/press_index_ex991.htm."""
    return {"cik": "1234567", "accession": "0001234567-26-000123", "form": "8-K",
            "acceptance_utc": "2026-08-26T20:21:19Z", "primary_doc": "exco-20260826.htm",
            "primary_doc_description": "8-K"}


def modern_pages() -> dict[str, bytes]:
    base = f"{SEC}/1234567/000123456726000123"
    return {f"{base}/0001234567-26-000123-index.htm": fixture("press_index_ex991.htm"),
            f"{base}/exco-q2pr.htm": fixture("press_release_ex991.htm")}


def synthetic(i: int, ai_mentions: int | None = None) -> tuple[dict, dict[str, bytes]]:
    """A small filing #i (cik 1) with an index page and an EX-99.1 holding `ai_mentions`
    uses of "AI" (default i) among 120 filler words (a release must have >= MIN_WORDS)."""
    acc = f"0000000001-26-{i:06d}"
    base = f"{SEC}/1/{acc.replace('-', '')}"
    index = (f'<table summary="Document Format Files"><tr><th>Seq</th><th>Description</th>'
             f'<th>Document</th><th>Type</th><th>Size</th></tr>'
             f'<tr><td>1</td><td>8-K</td><td><a href="{base[len("https://www.sec.gov"):]}/k.htm">k.htm</a></td>'
             f'<td>8-K</td><td>1</td></tr>'
             f'<tr><td>2</td><td>PR</td><td><a href="{base[len("https://www.sec.gov"):]}/pr.htm">pr.htm</a></td>'
             f'<td>EX-99.1</td><td>1</td></tr></table>')
    body = "<p>" + "AI " * (i if ai_mentions is None else ai_mentions) + "filler " * 120 + "</p>"
    filing = {"cik": "1", "accession": acc, "form": "8-K",
              "acceptance_utc": f"2026-01-{i:02d}T21:00:00Z", "primary_doc": "k.htm",
              "primary_doc_description": "8-K"}
    return filing, {f"{base}/{acc}-index.htm": index.encode(), f"{base}/pr.htm": body.encode()}


def batch(n: int) -> tuple[list[dict], FakeSEC]:
    """n synthetic filings (numbered 1..n) and a FakeSEC serving all of them."""
    filings, pages = [], {}
    for i in range(1, n + 1):
        filing, more = synthetic(i)
        filings.append(filing)
        pages.update(more)
    return filings, FakeSEC(pages)


def read_out(path: Path) -> list[dict]:
    with open(path, newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


# --------------------------------------------------------------- output schema
def test_output_schema_is_exactly_the_spec():
    assert pt.FIELDS == [
        "cik", "accession", "form", "acceptance_utc", "doc_name", "doc_type", "doc_url",
        "n_words", "term_artificial_intelligence", "term_ai", "term_generative", "term_gpu",
        "term_data_center", "term_machine_learning", "ai_terms_total", "ai_rate_per_1k",
        "status", "fetched_at_utc"]


def test_collector_uses_only_the_standard_library():
    """Collectors run in GitHub Actions without installs (only `.common` may be imported)."""
    tree = ast.parse((ROOT / "collectors" / "press_text.py").read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0:
            modules = [node.module or ""]
        else:
            continue
        for module in modules:
            assert module.split(".")[0] in sys.stdlib_module_names, module


def test_this_file_imports_only_the_standard_library_pytest_and_collectors():
    """CI runs this file with --noconftest on a CPython that has no pandas or numpy
    wheels yet; one stray third-party import would make that job fail at collection."""
    tree = ast.parse(Path(__file__).read_text(encoding="utf-8"))
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0, "relative import in a test file"
            imported.add((node.module or "").split(".")[0])
    assert imported <= set(sys.stdlib_module_names) | {"pytest", "collectors", "__future__"}, imported


# ------------------------------------------------------------- term counting
@pytest.mark.parametrize("text, expected", [
    ("AI", 1),
    ("AI-driven growth", 1),               # hyphen is a word boundary: counts
    ("AI-powered platforms", 1),
    ("(AI)", 1),
    ("AI's impact", 1),
    ("AI/ML workloads", 1),
    ("the end of AI.", 1),
    ("pre-AI era", 1),
    ("AI AI AI", 3),
    ("AI\nAI", 2),
    ("GenAI products", 1),                 # documented: GenAI counts as an AI mention
    ("genAI products", 1),
    ("GENAI roadmap", 1),                  # all-caps headline spelling
    ("Gen AI", 1),                         # two words: the standalone "AI" counts once
    ("genai", 0),                          # lower case is not the term
    ("Aid to partners", 0),                # "Aid" is not "AI"
    ("said", 0),
    ("SAID ALL AIDS", 0),
    ("AIM program", 0),
    ("MAIL service", 0),
    ("FAIR value", 0),
    ("Ai Weiwei", 0),                      # title case = a name, not the term
    ("ai", 0),                             # case-sensitive on purpose
    ("AI2 robotics", 0),
    ("A.I. team", 0),                      # documented: dotted form is not counted
])
def test_term_ai_edge_cases(text, expected):
    assert pt.count_terms(text)["term_ai"] == expected


@pytest.mark.parametrize("text, expected", [
    ("data center", 1), ("data centers", 1), ("Data Center revenue", 1),
    ("DATA CENTERS", 1), ("datacenter", 1), ("datacenters", 1), ("data-center designs", 1),
    ("data centre", 1), ("Data-Centre", 1),
    ("data\ncenter", 1), ("data \n  center", 1),
    ("metadata center", 0),                # whole words only
    ("database center", 0),
    ("data centered", 0), ("data central", 0),
    ("data center and data centers", 2),
])
def test_term_data_center_variants(text, expected):
    assert pt.count_terms(text)["term_data_center"] == expected


@pytest.mark.parametrize("text, expected", [
    ("GPU", 1), ("GPUs", 1), ("GPU-accelerated", 1), ("the GPU and the GPUs", 2),
    ("vGPU", 0), ("gpu", 0),
])
def test_term_gpu(text, expected):
    assert pt.count_terms(text)["term_gpu"] == expected


@pytest.mark.parametrize("column, text, expected", [
    ("term_artificial_intelligence", "Artificial Intelligence", 1),
    ("term_artificial_intelligence", "artificial-intelligence", 1),
    ("term_artificial_intelligence", "ARTIFICIAL\nINTELLIGENCE", 1),
    ("term_artificial_intelligence", "artificially intelligent", 0),
    ("term_generative", "Generative models", 1),
    ("term_generative", "degenerative disease", 0),
    ("term_machine_learning", "machine learning", 1),
    ("term_machine_learning", "Machine-Learning", 1),
    ("term_machine_learning", "machine  learning", 1),
    ("term_machine_learning", "machines learning", 0),
])
def test_other_terms(column, text, expected):
    assert pt.count_terms(text)[column] == expected


def test_total_counts_mentions_not_distinct_ideas():
    counts = pt.count_terms("Artificial intelligence (AI) and GPUs for generative AI")
    assert counts["term_artificial_intelligence"] == 1
    assert counts["term_ai"] == 2
    assert counts["term_generative"] == 1
    assert counts["term_gpu"] == 1
    assert counts["ai_terms_total"] == 5


def test_rate_per_1k_words():
    text = "AI AI " + "word " * 98                 # 2 AI mentions in 100 words
    counts = pt.count_terms(text)
    assert counts["n_words"] == 100
    assert counts["ai_terms_total"] == 2
    assert counts["ai_rate_per_1k"] == pytest.approx(20.0)


def test_rate_is_none_when_there_are_no_words():
    counts = pt.count_terms("  \n ")
    assert counts["n_words"] == 0 and counts["ai_terms_total"] == 0
    assert counts["ai_rate_per_1k"] is None


def test_word_count_ignores_punctuation_only_tokens():
    assert pt.count_words("a — b | c -- 1,234.5 $ •") == 4


def test_count_terms_ignores_whitespace_layout():
    spaced = "AI   and\n\n data \t center"
    assert pt.count_terms(spaced) == pt.count_terms("AI and data center")


@pytest.mark.parametrize("text, column", [
    ("machine\u2011learning", "term_machine_learning"),          # non-breaking hyphen (Word)
    ("machine\u2010learning", "term_machine_learning"),          # Unicode hyphen
    ("artificial\u2011intelligence", "term_artificial_intelligence"),
    ("data\u2011center", "term_data_center"),
    ("arti\u00adficial intelligence", "term_artificial_intelligence"),   # soft hyphen is invisible
    ("A\u200bI", "term_ai"),                                    # zero-width space inside a token
])
def test_typographic_hyphens_and_invisible_characters_do_not_hide_terms(text, column):
    assert pt.count_terms(text)[column] == 1


def test_non_breaking_hyphen_entity_in_html_is_matched():
    counts = pt.count_terms(pt.html_to_text("<p>machine&#8209;learning and AI&#8209;powered</p>"))
    assert counts["term_machine_learning"] == 1 and counts["term_ai"] == 1


def test_normalise_text_drops_invisible_characters_and_collapses_whitespace():
    messy = "\ufeff data\u00a0\u00a0center\u200b\n\n\t machine\u2011learning\u00ad \r\n"
    assert pt.normalise_text(messy) == "data center machine-learning"
    assert pt.normalise_text("") == "" and pt.normalise_text(" \n\t ") == ""


# ------------------------------------------------------------ html -> text
def test_html_to_text_removes_scripts_styles_comments_and_decodes_entities():
    markup = ("<html><head><style>.AI{color:red}</style><script>var x='AI GPU';</script></head>"
              "<body><!-- AI --><p>AT&amp;T&nbsp;said&#8217;s &lt;ok&gt;</p></body></html>")
    assert pt.html_to_text(markup) == "AT&T said’s <ok>"


def test_html_to_text_separates_blocks_but_not_inline_formatting():
    assert pt.html_to_text("<td>a</td><td>b</td>") == "a b"
    assert pt.html_to_text("<p>one</p><p>two</p>line<br>three") == "one two line three"
    assert pt.html_to_text("Gen<b>erative</b> mod<font>els</font>") == "Generative models"
    # a footnote marker must not glue itself to the word before it
    assert pt.count_terms(pt.html_to_text("AI<sup>(1)</sup> demand"))["term_ai"] == 1


def test_html_to_text_skips_hidden_inline_xbrl_header():
    markup = ('<div style="display:none"><ix:header><ix:hidden>AI GPU data center</ix:hidden>'
              "</ix:header></div><p>Visible</p>")
    assert pt.html_to_text(markup) == "Visible"


def test_html_to_text_survives_broken_markup():
    assert "AI" in pt.html_to_text("<p>unclosed <b>AI <i>tags")


def test_decode_bytes_falls_back_to_windows_1252():
    assert pt.decode_bytes(b"company\x92s AI") == "company’s AI"
    assert pt.decode_bytes("naïve".encode("utf-8")) == "naïve"


def test_document_text_html_fixture_counts():
    text = pt.document_text(fixture("press_release_ex991.htm"), "exco-q2pr.htm")
    # nothing from <script>, <style> or the comment leaked in
    assert "tracking" not in text and "font-family" not in text and "must not be counted" not in text
    assert "Exhibit 99.1" not in text              # <title> is not part of the release
    assert "Data Center growth" in text            # &nbsp; became a space
    assert "company’s" in text                # &#8217; decoded
    counts = pt.count_terms(text)
    assert counts["term_artificial_intelligence"] == 1
    assert counts["term_ai"] == 4      # headline, "AI-powered", "AI<sup>", "GenAI"; not Aid/Ai/AIM/MAIL
    assert counts["term_generative"] == 1
    assert counts["term_gpu"] == 2     # GPUs, GPU
    assert counts["term_data_center"] == 6   # nbsp headline, data centers, data-center, <b>Data</b> <i>Center</i>, datacenter, table cell
    assert counts["term_machine_learning"] == 2
    assert counts["ai_terms_total"] == 16
    assert counts["n_words"] == 195      # checked independently with awk on the extracted text
    assert counts["ai_rate_per_1k"] == pytest.approx(16 / 195 * 1000, rel=1e-6)


def test_document_text_plain_txt_is_not_parsed_as_html():
    text = pt.document_text(fixture("press_release_old.txt"), "dex991.txt")
    assert "<$5 million above plan" in text      # a "<" in prose is not a tag
    counts = pt.count_terms(text)
    assert counts["term_data_center"] == 1       # "data\ncenter" across a line break
    assert counts["term_artificial_intelligence"] == 1
    assert counts["term_ai"] == 0                # "A.I." and "SAID ALL AIDS" are not AI


def test_document_text_txt_with_html_inside_is_parsed_as_html():
    assert pt.document_text(b"<html><body><p>AI news</p></body></html>", "x.txt") == "AI news"


# ----------------------------------------------------------- index page parsing
def test_index_url():
    assert pt.index_url(1045810, "0001045810-26-000123") == (
        f"{SEC}/1045810/000104581026000123/0001045810-26-000123-index.htm")
    assert pt.index_url("0001045810", "0001045810-26-000123").startswith(f"{SEC}/1045810/")


def test_parse_index_reads_document_table():
    url = pt.index_url(1234567, "0001234567-26-000123")
    docs = pt.parse_index(fixture("press_index_ex991.htm").decode(), url)
    assert [(d.name, d.type) for d in docs] == [
        ("exco-20260826.htm", "8-K"),
        ("exco-q2slides.htm", "EX-99.2"),
        ("exco-q2pr.htm", "EX-99.1"),
        ("exco-q2pr.pdf", "EX-99.1"),
        ("logo.jpg", "GRAPHIC"),
        ("0001234567-26-000123.txt", ""),            # "Complete submission text file", blank type
        ("exco-20260826.xsd", "EX-101.SCH"),         # from the "Data Files" table
        ("exco-20260826_htm.xml", "XML"),
    ]
    by_name = {d.name: d for d in docs}
    # the inline-XBRL viewer link /ix?doc=... resolves to the real file
    assert by_name["exco-20260826.htm"].url == f"{SEC}/1234567/000123456726000123/exco-20260826.htm"
    assert by_name["exco-q2pr.htm"].url == f"{SEC}/1234567/000123456726000123/exco-q2pr.htm"
    assert by_name["exco-q2pr.htm"].description == "PRESS RELEASE"


def test_parse_index_ignores_links_that_leave_sec_gov_and_rows_without_links():
    markup = ('<table><tr><th>Seq</th><th>Description</th><th>Document</th><th>Type</th><th>Size</th></tr>'
              '<tr><td>1</td><td>x</td><td><a href="https://evil.example.com/pr.htm">pr.htm</a></td><td>EX-99.1</td><td>1</td></tr>'
              '<tr><td>2</td><td>y</td><td>no link here</td><td>EX-99.1</td><td>1</td></tr>'
              '<tr><td>3</td><td>z</td><td><a href="/Archives/edgar/data/1/2/pr.htm">pr.htm</a></td><td>EX-99.1</td><td>1</td></tr>'
              '</table>')
    docs = pt.parse_index(markup, pt.index_url(1, "0000000001-26-000001"))
    assert [d.url for d in docs] == [f"{SEC}/1/2/pr.htm"]


def test_parse_index_drops_viewer_links_whose_doc_parameter_leaves_sec_gov():
    markup = ('<table><tr><th>Seq</th><th>Description</th><th>Document</th><th>Type</th><th>Size</th></tr>'
              '<tr><td>1</td><td>x</td><td><a href="/ix?doc=https://evil.example.com/pr.htm">pr.htm</a></td>'
              '<td>EX-99.1</td><td>1</td></tr>'
              '<tr><td>2</td><td>y</td><td><a href="/ix?doc=/Archives/edgar/data/1/2/pr.htm&amp;xbrl=true">pr.htm</a></td>'
              '<td>EX-99.2</td><td>1</td></tr></table>')
    docs = pt.parse_index(markup, pt.index_url(1, "0000000001-26-000001"))
    assert [(d.url, d.type) for d in docs] == [(f"{SEC}/1/2/pr.htm", "EX-99.2")]


def test_parse_index_tolerates_missing_end_tags_and_header_less_tables():
    markup = ('<table><tr><td>1<td>8-K<td><a href="/Archives/edgar/data/1/2/k.htm">k.htm</a><td>8-K<td>5'
              '<tr><td>2<td>PR<td><a href="/Archives/edgar/data/1/2/pr.htm">pr.htm</a><td>EX-99.1<td>9</table>')
    docs = pt.parse_index(markup, pt.index_url(1, "0000000001-26-000001"))
    assert [(d.name, d.type) for d in docs] == [("k.htm", "8-K"), ("pr.htm", "EX-99.1")]


def test_parse_index_of_an_error_page_is_empty():
    assert pt.parse_index("<html><body>Request Rate Threshold Exceeded</body></html>",
                          pt.index_url(1, "0000000001-26-000001")) == []


# ------------------------------------------------------------ exhibit selection
def docs_of(fixture_name: str, cik: int, accession: str) -> list[pt.Doc]:
    return pt.parse_index(fixture(fixture_name).decode(), pt.index_url(cik, accession))


def test_choose_exhibit_prefers_ex_99_1_over_other_exhibits_and_pdf_copies():
    docs = docs_of("press_index_ex991.htm", 1234567, "0001234567-26-000123")
    chosen = pt.choose_exhibit(docs, "exco-20260826.htm", "8-K")
    assert (chosen.name, chosen.type) == ("exco-q2pr.htm", "EX-99.1")     # not slides (99.2), not the PDF


def test_choose_exhibit_falls_back_to_lowest_numbered_ex_99():
    docs = docs_of("press_index_ex99_only.htm", 7654321, "0007654321-06-004455")
    # EX-99.3 is listed before EX-99.2 on the page; the lower number wins
    assert pt.choose_exhibit(docs, "d8k.txt", "FORM 8-K").name == "dex992.txt"


def test_choose_exhibit_type_variants():
    def d(t):
        return pt.Doc(name="a.htm", url="u", type=t)
    assert pt.choose_exhibit([d("EX-99.01")]).type == "EX-99.01"
    assert pt.choose_exhibit([d(" ex-99.1 ")]).type == " ex-99.1 "
    assert pt.choose_exhibit([pt.Doc("b.htm", "u", "EX-99.2"), pt.Doc("a.htm", "u", "EX-99")]).type == "EX-99"
    assert pt.choose_exhibit([d("EX-10.1"), d("EX-101.INS"), d("8-K")]) is None
    assert pt.choose_exhibit([]) is None


def test_choose_exhibit_primary_document_when_described_as_press_release():
    docs = docs_of("press_index_primary_release.htm", 1111111, "0001111111-12-000077")
    chosen = pt.choose_exhibit(docs, "d8k.htm", "8-K")
    assert (chosen.name, chosen.type) == ("d8k.htm", "8-K")
    assert pt.choose_exhibit(docs, "some_other_file.htm", "8-K") is None   # primary not in table


def test_choose_exhibit_primary_description_can_come_from_the_filings_table():
    docs = docs_of("press_index_no_exhibit.htm", 2222222, "0002222222-09-000031")
    assert pt.choose_exhibit(docs, "form8k.htm", "FORM 8-K") is None
    assert pt.choose_exhibit(docs, "form8k.htm", "Quarterly Earnings Release").name == "form8k.htm"


def test_choose_exhibit_skips_pdfs_and_has_no_exhibit_fallback_for_plain_8k():
    docs = docs_of("press_index_no_exhibit.htm", 2222222, "0002222222-09-000031")
    assert pt.choose_exhibit(docs, "form8k.htm", "FORM 8-K") is None       # only EX-99.1 is a PDF


def test_parse_index_real_edgar_header_markup_relative_links_and_encoded_names():
    """EDGAR wraps header labels in <acronym>; links may be relative; file names may hold %20."""
    markup = (
        '<table class="tableFile" summary="Document Format Files"><tr>'
        '<th scope="col" style="width: 5%;"><acronym title="Sequence Number">Seq</acronym></th>'
        '<th scope="col">Description</th><th scope="col">Document</th>'
        '<th scope="col"><acronym title="Document Type">Type</acronym></th><th scope="col">Size</th></tr>'
        '<tr><td scope="row">1</td><td scope="row">EXHIBIT 99.1</td><td scope="row">'
        '<a href="q3pr.htm">q3pr.htm</a></td><td scope="row">EX-99.1</td><td scope="row">1</td></tr>'
        '<tr><td scope="row">2</td><td scope="row">CFO COMMENTARY</td><td scope="row">'
        '<a href="/Archives/edgar/data/1/2/cfo%20commentary.htm">cfo commentary.htm</a></td>'
        '<td scope="row">EX-99.2</td><td scope="row">1</td></tr></table>')
    docs = pt.parse_index(markup, pt.index_url(1, "0000000001-26-000002"))
    assert [(d.name, d.type, d.description) for d in docs] == [
        ("q3pr.htm", "EX-99.1", "EXHIBIT 99.1"), ("cfo commentary.htm", "EX-99.2", "CFO COMMENTARY")]
    assert docs[0].url == f"{SEC}/1/000000000126000002/q3pr.htm"     # relative to the index page
    assert docs[1].url == f"{SEC}/1/2/cfo%20commentary.htm"           # still URL-encoded for fetching


def test_parse_index_follows_the_header_names_not_fixed_positions():
    markup = ('<table><tr><th>Seq</th><th>Document</th><th>Type</th><th>Description</th><th>Size</th></tr>'
              '<tr><td>1</td><td><a href="/Archives/edgar/data/1/2/a.htm">a.htm</a></td>'
              '<td>EX-99.1</td><td>PR</td><td>9</td></tr></table>')
    docs = pt.parse_index(markup, pt.index_url(1, "0000000001-26-000002"))
    assert [(d.name, d.type, d.description) for d in docs] == [("a.htm", "EX-99.1", "PR")]


def test_choose_exhibit_ex_99_10_is_not_mistaken_for_ex_99_1():
    def d(name, t):
        return pt.Doc(name=name, url="u", type=t)
    docs = [d("ten.htm", "EX-99.10"), d("one.htm", "EX-99.1"), d("two.htm", "EX-99.2")]
    assert pt.choose_exhibit(docs).name == "one.htm"
    assert pt.choose_exhibit([d("ten.htm", "EX-99.10"), d("two.htm", "EX-99.2")]).name == "two.htm"
    assert pt.choose_exhibit([d("ten.htm", "EX-99.10")]).name == "ten.htm"


@pytest.mark.parametrize("description, expected", [
    ("Press Release", True), ("EARNINGS PRESS RELEASE", True), ("Q3 2012 Earnings Release", True),
    ("News Release", True), ("press\nrelease", True),
    ("FORM 8-K", False), ("Annual Report", False), ("Release of funds", False), ("", False),
])
def test_primary_document_counts_as_the_release_only_when_described_as_one(description, expected):
    primary = pt.Doc(name="d8k.htm", url="u", type="8-K", description=description)
    assert (pt.choose_exhibit([primary], "d8k.htm", "") is primary) is expected


# --------------------------------------------------------------- one filing
def test_process_filing_ok(tmp_path):
    sec = FakeSEC(modern_pages())
    row, note = pt.process_filing(modern_filing(), sec, tmp_path)
    base = f"{SEC}/1234567/000123456726000123"
    assert note == ""
    assert set(row) == set(pt.FIELDS)
    assert (row["cik"], row["accession"], row["form"]) == (1234567, "0001234567-26-000123", "8-K")
    assert row["acceptance_utc"] == "2026-08-26T20:21:19Z"
    assert (row["doc_name"], row["doc_type"]) == ("exco-q2pr.htm", "EX-99.1")
    assert row["doc_url"] == f"{base}/exco-q2pr.htm"
    assert row["status"] == "ok"
    assert row["ai_terms_total"] == 16 and row["n_words"] == 195
    assert row["ai_rate_per_1k"] == pytest.approx(16 / 195 * 1000, rel=1e-6)
    assert row["fetched_at_utc"].endswith("Z")
    assert sec.calls == [f"{base}/0001234567-26-000123-index.htm", f"{base}/exco-q2pr.htm"]


def test_process_filing_caches_raw_pages_gzipped_and_never_refetches(tmp_path):
    sec = FakeSEC(modern_pages())
    first, _ = pt.process_filing(modern_filing(), sec, tmp_path)
    assert len(sec.calls) == 2
    cached = sorted(p.relative_to(tmp_path).as_posix() for p in tmp_path.rglob("*.gz"))
    assert cached == ["doc/0001234567-26-000123__exco-q2pr.htm.gz",
                      "index/0001234567-26-000123.html.gz"]
    raw = gzip.decompress((tmp_path / "doc" / "0001234567-26-000123__exco-q2pr.htm.gz").read_bytes())
    assert raw == fixture("press_release_ex991.htm")          # the raw document, byte for byte
    second, _ = pt.process_filing(modern_filing(), sec, tmp_path)
    assert len(sec.calls) == 2                                # served from the cache
    assert {k: v for k, v in second.items() if k != "fetched_at_utc"} == \
           {k: v for k, v in first.items() if k != "fetched_at_utc"}


def test_process_filing_refetches_a_corrupt_cache_file(tmp_path):
    sec = FakeSEC(modern_pages())
    pt.process_filing(modern_filing(), sec, tmp_path)
    (tmp_path / "doc" / "0001234567-26-000123__exco-q2pr.htm.gz").write_bytes(b"not gzip at all")
    row, _ = pt.process_filing(modern_filing(), sec, tmp_path)
    assert row["status"] == "ok"
    assert len(sec.calls) == 3                                # only the exhibit was fetched again


def test_process_filing_no_exhibit(tmp_path):
    filing = {"cik": "2222222", "accession": "0002222222-09-000031", "form": "8-K",
              "acceptance_utc": "2009-05-01T20:00:00Z", "primary_doc": "form8k.htm",
              "primary_doc_description": "FORM 8-K"}
    sec = FakeSEC({pt.index_url(2222222, filing["accession"]): fixture("press_index_no_exhibit.htm")})
    row, note = pt.process_filing(filing, sec, tmp_path)
    assert row["status"] == "no_exhibit"
    assert note
    assert row["doc_name"] == "" and row["n_words"] == "" and row["ai_rate_per_1k"] == ""
    assert len(sec.calls) == 1                                 # no exhibit request was made


def test_process_filing_uses_primary_document_when_it_is_the_press_release(tmp_path):
    filing = {"cik": "1111111", "accession": "0001111111-12-000077", "form": "8-K",
              "acceptance_utc": "2012-10-25T20:10:00Z", "primary_doc": "d8k.htm",
              "primary_doc_description": "8-K"}
    base = f"{SEC}/1111111/000111111112000077"
    sec = FakeSEC({f"{base}/0001111111-12-000077-index.htm": fixture("press_index_primary_release.htm"),
                   f"{base}/d8k.htm": b"<html><body><p>Quarterly results. Data center sales and AI rose. "
                                      + b"Filler " * 120 + b"</p></body></html>"})
    row, _ = pt.process_filing(filing, sec, tmp_path)
    assert (row["status"], row["doc_name"], row["doc_type"]) == ("ok", "d8k.htm", "8-K")
    assert row["term_ai"] == 1 and row["term_data_center"] == 1


@pytest.mark.parametrize("failure, status", [
    (HttpError(404, "u"), "http_404"),
    (HttpError(403, "u"), "http_403"),
    (HttpError(503, "u"), "http_503"),
    (TimeoutError("timed out"), "error"),
    (ConnectionResetError("reset"), "error"),
])
def test_process_filing_index_failures_become_status_not_exceptions(tmp_path, failure, status):
    filing = modern_filing()
    sec = FakeSEC({pt.index_url(1234567, filing["accession"]): failure})
    row, note = pt.process_filing(filing, sec, tmp_path)
    assert row["status"] == status
    assert note
    assert row["doc_name"] == "" and row["n_words"] == "" and row["term_ai"] == ""
    assert not list(tmp_path.rglob("*.gz"))                    # failures are never cached


def test_process_filing_exhibit_http_error_keeps_the_doc_identity(tmp_path):
    pages = modern_pages()
    pages[f"{SEC}/1234567/000123456726000123/exco-q2pr.htm"] = HttpError(429, "u")
    row, _ = pt.process_filing(modern_filing(), FakeSEC(pages), tmp_path)
    assert row["status"] == "http_429"
    assert (row["doc_name"], row["doc_type"]) == ("exco-q2pr.htm", "EX-99.1")
    assert row["n_words"] == ""


def test_process_filing_index_page_without_table_is_an_error_and_not_cached(tmp_path):
    filing = modern_filing()
    sec = FakeSEC({pt.index_url(1234567, filing["accession"]): b"<html><body>Rate limited</body></html>"})
    row, _ = pt.process_filing(filing, sec, tmp_path)
    assert row["status"] == "error"
    assert not list(tmp_path.rglob("*.gz"))


@pytest.mark.parametrize("body", [b"   \n", b"<html><body><script>var a=1;</script></body></html>"])
def test_process_filing_empty_exhibit_is_an_error(tmp_path, body):
    pages = modern_pages()
    pages[f"{SEC}/1234567/000123456726000123/exco-q2pr.htm"] = body
    row, _ = pt.process_filing(modern_filing(), FakeSEC(pages), tmp_path)
    assert row["status"] == "error"
    assert row["n_words"] == "" and row["ai_rate_per_1k"] == ""


def test_process_filing_plain_text_exhibit_of_a_2006_filing_end_to_end(tmp_path):
    filing = {"cik": "7654321", "accession": "0007654321-06-004455", "form": "8-K",
              "acceptance_utc": "2006-02-09T21:05:00Z", "primary_doc": "d8k.txt",
              "primary_doc_description": "FORM 8-K"}
    base = f"{SEC}/7654321/000765432106004455"
    sec = FakeSEC({f"{base}/0007654321-06-004455-index.htm": fixture("press_index_ex99_only.htm"),
                   f"{base}/dex992.txt": fixture("press_release_old.txt")})
    row, note = pt.process_filing(filing, sec, tmp_path)
    assert note == ""
    assert (row["status"], row["doc_name"], row["doc_type"]) == ("ok", "dex992.txt", "EX-99.2")
    assert row["doc_url"] == f"{base}/dex992.txt"
    assert row["n_words"] == 142                         # checked independently with awk
    assert (row["term_data_center"], row["term_artificial_intelligence"], row["term_ai"]) == (1, 1, 0)
    assert row["ai_rate_per_1k"] == pytest.approx(2 / 142 * 1000, rel=1e-6)
    assert [u.rsplit("/", 1)[-1] for u in sec.calls] == ["0007654321-06-004455-index.htm", "dex992.txt"]


def test_process_filing_exhibit_failure_caches_the_index_but_not_the_exhibit(tmp_path):
    pages = modern_pages()
    pages[f"{SEC}/1234567/000123456726000123/exco-q2pr.htm"] = HttpError(503, "u")
    sec = FakeSEC(pages)
    row, _ = pt.process_filing(modern_filing(), sec, tmp_path)
    assert row["status"] == "http_503"
    assert [p.relative_to(tmp_path).as_posix() for p in tmp_path.rglob("*.gz")] == [
        "index/0001234567-26-000123.html.gz"]
    sec.pages[f"{SEC}/1234567/000123456726000123/exco-q2pr.htm"] = fixture("press_release_ex991.htm")
    row, _ = pt.process_filing(modern_filing(), sec, tmp_path)         # the retry succeeds...
    assert row["status"] == "ok"
    assert len(sec.calls) == 3                                         # ...and reuses the cached index


@pytest.mark.parametrize("page", [
    b"<html><body><h1>Request Rate Threshold Exceeded</h1><p>Your IP has been blocked.</p></body></html>",
    b"<html><head><title>SEC.gov</title></head><body>Your Request Originates from an "
    b"Undeclared Automated Tool</body></html>",
])
def test_process_filing_sec_block_page_served_with_http_200_is_an_error_and_not_cached(tmp_path, page):
    pages = modern_pages()
    pages[f"{SEC}/1234567/000123456726000123/exco-q2pr.htm"] = page
    row, note = pt.process_filing(modern_filing(), FakeSEC(pages), tmp_path)
    assert row["status"] == "error" and "rate-limit" in note
    assert row["n_words"] == "" and row["ai_rate_per_1k"] == ""
    assert not (tmp_path / "doc").exists()                  # never stored as if it were the release


def test_a_long_real_release_that_quotes_the_block_page_phrase_is_not_rejected(tmp_path):
    body = ("<html><body><p>" + "word " * 6000 + "Request Rate Threshold Exceeded</p></body></html>").encode()
    assert len(body) > pt._BLOCK_PAGE_MAX_BYTES
    pages = modern_pages()
    pages[f"{SEC}/1234567/000123456726000123/exco-q2pr.htm"] = body
    row, _ = pt.process_filing(modern_filing(), FakeSEC(pages), tmp_path)
    assert row["status"] == "ok" and row["n_words"] == 6004


def test_an_empty_exhibit_is_not_cached_so_the_retry_can_succeed(tmp_path):
    pages = modern_pages()
    url = f"{SEC}/1234567/000123456726000123/exco-q2pr.htm"
    pages[url] = b""                                        # a transient empty HTTP 200
    sec = FakeSEC(pages)
    first, _ = pt.process_filing(modern_filing(), sec, tmp_path)
    assert first["status"] == "error" and not (tmp_path / "doc").exists()
    sec.pages[url] = fixture("press_release_ex991.htm")
    second, _ = pt.process_filing(modern_filing(), sec, tmp_path)
    assert second["status"] == "ok" and second["n_words"] == 195


def wrapper_pages(words: int) -> dict[str, bytes]:
    """The modern filing whose EX-99.1 holds only `words` words (a cover page)."""
    pages = modern_pages()
    body = "<html><body><p>" + "wrapper " * words + "</p></body></html>"
    pages[f"{SEC}/1234567/000123456726000123/exco-q2pr.htm"] = body.encode()
    return pages


def test_process_filing_cover_page_is_too_short_not_an_ai_rate_of_zero(tmp_path):
    sec = FakeSEC(wrapper_pages(30))
    row, note = pt.process_filing(modern_filing(), sec, tmp_path)
    assert row["status"] == "too_short"
    assert "30 words" in note
    assert (row["doc_name"], row["doc_type"]) == ("exco-q2pr.htm", "EX-99.1")   # which file was read stays visible
    assert row["n_words"] == "" and row["ai_terms_total"] == "" and row["ai_rate_per_1k"] == ""
    assert all(row[col] == "" for col in pt.TERM_COLUMNS)
    assert not (tmp_path / "doc").exists()                   # only validated releases are cached


def test_too_short_boundary_is_exactly_min_words(tmp_path):
    just_enough, _ = pt.process_filing(modern_filing(), FakeSEC(wrapper_pages(pt.MIN_WORDS)), tmp_path / "a")
    one_less, _ = pt.process_filing(modern_filing(), FakeSEC(wrapper_pages(pt.MIN_WORDS - 1)), tmp_path / "b")
    assert (just_enough["status"], just_enough["n_words"]) == ("ok", pt.MIN_WORDS)
    assert one_less["status"] == "too_short"


def test_a_lone_too_short_row_is_retried_and_never_cached_as_the_release(tmp_path):
    filings, sec = batch(2)
    out, cache = tmp_path / "out.csv", tmp_path / "c"
    short_url = f"{SEC}/1/{filings[1]['accession'].replace('-', '')}/pr.htm"
    sec.pages[short_url] = b"<p>Please enable JavaScript.</p>"      # e.g. an interstitial served with HTTP 200
    first = pt.run(filings, out_path=out, cache_dir=cache, fetch=sec)
    assert first["statuses"] == {"ok": 1, "too_short": 1} and first["stopped_early"] is False
    assert not (cache / "doc" / f"{filings[1]['accession']}__pr.htm.gz").exists()
    sec.pages[short_url] = b"<p>" + b"Real release text. " * 60 + b"</p>"   # the block has lifted
    sec.calls.clear()
    again = pt.run(filings, out_path=out, cache_dir=cache, fetch=sec)
    assert [u.rsplit("/", 1)[-1] for u in sec.calls] == ["pr.htm"]     # index page came from the cache
    assert again["attempted"] == 1 and again["kept_ok"] == 1 and again["statuses"] == {"ok": 1}
    assert {r["status"] for r in read_out(out)} == {"ok"}


def test_ok_rows_written_before_the_length_rule_are_rechecked(tmp_path):
    filings, sec = batch(1)
    sec.pages[f"{SEC}/1/{filings[0]['accession'].replace('-', '')}/pr.htm"] = b"<p>Cover page only.</p>"
    out = tmp_path / "out.csv"
    stale = {col: "" for col in pt.FIELDS}
    stale.update(cik="1", accession=filings[0]["accession"], status="ok", n_words="3",
                 term_ai="0", ai_terms_total="0", ai_rate_per_1k="0.0")
    with open(out, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=pt.FIELDS)
        writer.writeheader()
        writer.writerow(stale)
    stats = pt.run(filings, out_path=out, cache_dir=tmp_path / "c", fetch=sec)
    assert stats["kept_ok"] == 0 and stats["statuses"] == {"too_short": 1}
    assert read_out(out)[0]["status"] == "too_short" and read_out(out)[0]["ai_rate_per_1k"] == ""


def test_run_a_streak_of_too_short_pages_looks_like_a_block_page_and_stops(tmp_path):
    """An interstitial served with HTTP 200 reads as a few words, again and again."""
    filings, sec = batch(8)
    for f in filings:
        sec.pages[f"{SEC}/1/{f['accession'].replace('-', '')}/pr.htm"] = b"<p>Please enable JavaScript.</p>"
    stats = pt.run(filings, out_path=tmp_path / "out.csv", cache_dir=tmp_path / "c", fetch=sec,
                   max_consecutive_failures=3)
    assert stats["stop_reason"] == "repeated failures" and stats["statuses"] == {"too_short": 3}


def test_run_a_streak_of_unparsable_index_pages_stops_the_run(tmp_path):
    filings, _ = batch(6)
    junk = FakeSEC({pt.index_url(1, f["accession"]): b"<html><body>Service unavailable</body></html>"
                    for f in filings})
    stats = pt.run(filings, out_path=tmp_path / "out.csv", cache_dir=tmp_path / "c", fetch=junk,
                   max_consecutive_failures=3)
    assert stats["stopped_early"] is True and stats["statuses"] == {"error": 3}
    assert len(junk.calls) == 3


def test_fetched_at_of_a_cached_exhibit_is_the_time_it_was_downloaded(tmp_path):
    sec = FakeSEC(modern_pages())
    pt.process_filing(modern_filing(), sec, tmp_path)
    when = datetime(2020, 1, 2, 3, 4, 5, tzinfo=timezone.utc).timestamp()
    cached = tmp_path / "doc" / "0001234567-26-000123__exco-q2pr.htm.gz"
    os.utime(cached, (when, when))
    row, _ = pt.process_filing(modern_filing(), sec, tmp_path)
    assert row["fetched_at_utc"] == "2020-01-02T03:04:05Z"
    assert len(sec.calls) == 2                               # nothing was downloaded again


# ------------------------------------------------------ resumability (no network)
def test_needs_fetch_only_ok_rows_of_plausible_length_are_final():
    assert pt.needs_fetch(None)
    assert not pt.needs_fetch({"status": "ok", "n_words": "500"})
    assert not pt.needs_fetch({"status": "ok", "n_words": str(pt.MIN_WORDS)})
    for status in ("no_exhibit", "too_short", "http_404", "http_503", "error", ""):
        assert pt.needs_fetch({"status": status, "n_words": "500"})
    # an ok row from before the too_short rule existed, or one with no word count at all
    assert pt.needs_fetch({"status": "ok", "n_words": str(pt.MIN_WORDS - 1)})
    assert pt.needs_fetch({"status": "ok", "n_words": ""})
    assert pt.needs_fetch({"status": "ok"})


def test_pending_filings_skips_ok_retries_the_rest_newest_first():
    filings, _ = batch(5)
    existing = {filings[0]["accession"]: {"status": "ok", "n_words": "500"},
                filings[1]["accession"]: {"status": "http_503"},
                filings[2]["accession"]: {"status": "no_exhibit"}}
    todo = pt.pending_filings(filings, existing)
    assert [f["accession"] for f in todo] == [filings[4]["accession"], filings[3]["accession"],
                                              filings[2]["accession"], filings[1]["accession"]]


def test_pending_filings_filters_limit_and_duplicates():
    filings, _ = batch(4)
    filings.append(dict(filings[0]))                                    # duplicate accession
    filings.append({**filings[1], "cik": "2", "accession": "0000000002-20-000001",
                    "acceptance_utc": "2020-06-01T20:00:00Z"})
    assert len(pt.pending_filings(filings, {})) == 5
    assert [f["cik"] for f in pt.pending_filings(filings, {}, ciks=[2])] == ["2"]
    assert len(pt.pending_filings(filings, {}, since=2026)) == 4        # drops the 2020 filing
    assert len(pt.pending_filings(filings, {}, since=2021, limit=2)) == 2
    assert pt.pending_filings(filings, {}, limit=0) == []
    assert pt.pending_filings([{"cik": "1", "accession": "", "acceptance_utc": "2026-01-01T00:00:00Z"}], {}) == []


def test_run_writes_schema_sorted_rows_and_counts(tmp_path):
    filings, sec = batch(3)
    out = tmp_path / "press_text_features.csv"
    stats = pt.run(filings, out_path=out, cache_dir=tmp_path / "cache", fetch=sec)
    rows = read_out(out)
    assert list(rows[0].keys()) == pt.FIELDS
    assert [r["accession"] for r in rows] == [f["accession"] for f in filings]   # sorted by cik, time
    assert [r["term_ai"] for r in rows] == ["1", "2", "3"]
    assert all(r["status"] == "ok" for r in rows)
    assert float(rows[0]["ai_rate_per_1k"]) == pytest.approx(1 / 121 * 1000, rel=1e-4)
    assert stats == {"total_rows": 3, "attempted": 3, "kept_ok": 0, "stopped_early": False,
                     "stop_reason": "", "statuses": {"ok": 3}}


def test_run_resumes_keeps_ok_rows_and_retries_the_others(tmp_path):
    filings, sec = batch(4)
    out = tmp_path / "out.csv"
    cache = tmp_path / "cache"
    # first run: filing 2 hits a transient server error, filing 3 has no usable index
    sec.pages[pt.index_url(1, filings[1]["accession"])] = HttpError(503, "u")
    sec.pages[pt.index_url(1, filings[2]["accession"])] = b"<html>oops</html>"
    pt.run(filings, out_path=out, cache_dir=cache, fetch=sec)
    first = {r["accession"]: r for r in read_out(out)}
    assert [first[f["accession"]]["status"] for f in filings] == ["ok", "http_503", "error", "ok"]
    assert first[filings[1]["accession"]]["n_words"] == ""

    # mark filing 1's stored row so we can prove it is not recomputed
    rows = list(first.values())
    rows[0]["n_words"] = "999"
    with open(out, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=pt.FIELDS)
        writer.writeheader()
        writer.writerows(rows)

    # second run: the SEC is healthy again; only the two non-ok filings are fetched
    filings2, healthy = batch(4)
    stats = pt.run(filings2, out_path=out, cache_dir=cache, fetch=healthy)
    second = {r["accession"]: r for r in read_out(out)}
    assert stats["kept_ok"] == 2 and stats["attempted"] == 2
    assert all(r["status"] == "ok" for r in second.values())
    assert second[filings[0]["accession"]]["n_words"] == "999"            # kept as is
    assert second[filings[1]["accession"]]["term_ai"] == "2"             # retried and filled in
    assert second[filings[2]["accession"]]["term_ai"] == "3"
    fetched = {url.rsplit("/", 1)[0] for url in healthy.calls}
    assert fetched == {f"{SEC}/1/{filings[1]['accession'].replace('-', '')}",
                       f"{SEC}/1/{filings[2]['accession'].replace('-', '')}"}


def test_run_third_pass_makes_no_requests_when_everything_is_ok(tmp_path):
    filings, sec = batch(3)
    out = tmp_path / "out.csv"
    pt.run(filings, out_path=out, cache_dir=tmp_path / "c", fetch=sec)
    quiet = FakeSEC()
    stats = pt.run(filings, out_path=out, cache_dir=tmp_path / "c", fetch=quiet)
    assert quiet.calls == [] and stats["attempted"] == 0 and stats["total_rows"] == 3


def test_run_since_and_ciks_do_not_drop_or_retry_rows_outside_the_filter(tmp_path):
    filings, sec = batch(3)
    old, more = synthetic(9)
    old = {**old, "acceptance_utc": "2010-01-05T21:00:00Z"}
    sec.pages.update(more)
    everything = filings + [old]
    out = tmp_path / "out.csv"
    pt.run(everything, out_path=out, cache_dir=tmp_path / "c", fetch=sec)
    rows = read_out(out)
    assert len(rows) == 4
    for row in rows:                                                    # pretend every row failed last time
        row["status"] = "http_503"
    with open(out, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=pt.FIELDS)
        writer.writeheader()
        writer.writerows(rows)

    pt.run(everything, out_path=out, cache_dir=tmp_path / "c", fetch=sec, since=2026)
    statuses = {r["accession"]: r["status"] for r in read_out(out)}
    assert len(statuses) == 4                                           # nothing was dropped
    assert statuses[old["accession"]] == "http_503"                     # the 2010 row was outside --since
    assert [statuses[f["accession"]] for f in filings] == ["ok"] * 3    # the 2026 rows were retried

    quiet = FakeSEC()
    stats = pt.run(everything, out_path=out, cache_dir=tmp_path / "c", fetch=quiet, ciks=[999])
    assert stats["attempted"] == 0 and quiet.calls == [] and len(read_out(out)) == 4


def test_run_limit(tmp_path):
    filings, sec = batch(5)
    out = tmp_path / "out.csv"
    pt.run(filings, out_path=out, cache_dir=tmp_path / "c", fetch=sec, limit=2)
    rows = read_out(out)
    assert len(rows) == 2
    assert {r["accession"] for r in rows} == {filings[4]["accession"], filings[3]["accession"]}   # newest first


def test_run_saves_partial_progress_every_n_filings(tmp_path):
    filings, sec = batch(5)
    out = tmp_path / "out.csv"
    seen = {}

    def spying_fetch(url: str) -> bytes:
        if "000000000126000003" in url and "index" in url and "at_filing_3" not in seen:
            # filings are processed newest first (5, 4, 3...): when the third is being
            # fetched, the two before it must already be on disk (save_every=2)
            seen["at_filing_3"] = len(read_out(out)) if out.exists() else 0
        return sec(url)

    pt.run(filings, out_path=out, cache_dir=tmp_path / "c", fetch=spying_fetch, save_every=2)
    assert seen["at_filing_3"] == 2
    assert len(read_out(out)) == 5
    assert not list(tmp_path.glob("*.tmp"))                              # temp file replaced, not left behind


def test_run_saves_progress_when_interrupted(tmp_path):
    filings, sec = batch(5)
    out = tmp_path / "out.csv"
    sec.pages[pt.index_url(1, filings[2]["accession"])] = KeyboardInterrupt()   # 3rd processed = filing 3
    with pytest.raises(KeyboardInterrupt):
        pt.run(filings, out_path=out, cache_dir=tmp_path / "c", fetch=sec, save_every=1000)
    assert {r["accession"] for r in read_out(out)} == {filings[4]["accession"], filings[3]["accession"]}


def test_run_stops_early_after_repeated_hard_failures_but_saves(tmp_path):
    filings, _ = batch(8)
    blocked = FakeSEC({pt.index_url(1, f["accession"]): HttpError(403, "u") for f in filings})
    out = tmp_path / "out.csv"
    stats = pt.run(filings, out_path=out, cache_dir=tmp_path / "c", fetch=blocked,
                   max_consecutive_failures=3)
    assert stats["stopped_early"] is True and stats["attempted"] == 3
    assert len(blocked.calls) == 3                                       # did not keep hammering
    assert [r["status"] for r in read_out(out)] == ["http_403"] * 3


def test_run_404s_and_missing_exhibits_do_not_trip_the_breaker(tmp_path):
    filings, _ = batch(6)
    sec = FakeSEC()                                                      # every URL -> 404
    stats = pt.run(filings, out_path=tmp_path / "out.csv", cache_dir=tmp_path / "c", fetch=sec,
                   max_consecutive_failures=3)
    assert stats["stopped_early"] is False and stats["attempted"] == 6
    assert stats["statuses"] == {"http_404": 6}


def test_run_filings_without_an_exhibit_do_not_trip_the_breaker(tmp_path):
    """A long run of no_exhibit rows is normal data (plain 8-Ks), not a blocked client."""
    filings, _ = batch(6)
    no_exhibit = fixture("press_index_no_exhibit.htm")
    sec = FakeSEC({pt.index_url(1, f["accession"]): no_exhibit for f in filings})
    filings = [{**f, "primary_doc": "form8k.htm", "primary_doc_description": "FORM 8-K"} for f in filings]
    stats = pt.run(filings, out_path=tmp_path / "out.csv", cache_dir=tmp_path / "c", fetch=sec,
                   max_consecutive_failures=3)
    assert stats["stopped_early"] is False and stats["statuses"] == {"no_exhibit": 6}


def test_run_one_success_resets_the_failure_streak(tmp_path):
    filings, sec = batch(6)                                              # processed order: 6,5,4,3,2,1
    for i in (6, 5, 3, 2):
        sec.pages[pt.index_url(1, filings[i - 1]["accession"])] = HttpError(500, "u")
    stats = pt.run(filings, out_path=tmp_path / "out.csv", cache_dir=tmp_path / "c", fetch=sec,
                   max_consecutive_failures=3)
    # order 6(500) 5(500) 4(ok) 3(500) 2(500) 1(ok): the streak peaks at 2, never reaching 3
    assert stats["stopped_early"] is False and stats["attempted"] == 6


def test_main_end_to_end_with_patched_paths(tmp_path, monkeypatch):
    filings, sec = batch(3)
    filings_csv = tmp_path / "item202_filings.csv"
    with open(filings_csv, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(filings[0]))
        writer.writeheader()
        writer.writerows(filings)
    logged = []
    monkeypatch.setattr(pt, "FILINGS", filings_csv)
    monkeypatch.setattr(pt, "OUT", tmp_path / "press_text_features.csv")
    monkeypatch.setattr(pt, "CACHE_DIR", tmp_path / "cache")
    monkeypatch.setattr(pt, "sec_fetch", sec)
    monkeypatch.setattr(pt, "log_provenance", lambda *a, **k: logged.append((a, k)))
    pt.main(["--limit", "2", "--since", "2026"])
    assert len(read_out(tmp_path / "press_text_features.csv")) == 2
    assert len(logged) == 1 and logged[0][0][0] == "press_text_features" and logged[0][0][2] == 2
    pt.main([])                                                          # resumes: only the third filing is fetched
    assert len(read_out(tmp_path / "press_text_features.csv")) == 3
    assert len(logged) == 2 and logged[1][0][2] == 3


# ------------------------------------------------- wall-clock budget (fake clock)
class FakeClock:
    """A clock the test advances by hand, in seconds."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def taking(sec: FakeSEC, clock: FakeClock, seconds: float):
    """Wrap a FakeSEC so that every request advances the fake clock by `seconds`."""
    def fetch(url: str) -> bytes:
        clock.now += seconds
        return sec(url)
    return fetch


def test_run_stops_at_the_time_budget_saves_and_the_next_run_resumes(tmp_path):
    filings, sec = batch(6)
    clock = FakeClock()
    out = tmp_path / "out.csv"
    stats = pt.run(filings, out_path=out, cache_dir=tmp_path / "c", fetch=taking(sec, clock, 60),
                   max_minutes=2.5, clock=clock)
    # a filing is 2 requests = 2 fake minutes: elapsed 0 -> process, 2 -> process, 4 >= 2.5 -> stop
    assert stats["stopped_early"] is True and stats["stop_reason"] == "time budget"
    assert stats["attempted"] == 2
    assert {r["accession"] for r in read_out(out)} == {filings[5]["accession"], filings[4]["accession"]}

    resumed = pt.run(filings, out_path=out, cache_dir=tmp_path / "c", fetch=sec)   # no budget this time
    assert resumed["stop_reason"] == "" and resumed["stopped_early"] is False
    assert resumed["attempted"] == 4 and resumed["kept_ok"] == 2
    assert len(read_out(out)) == 6 and all(r["status"] == "ok" for r in read_out(out))


def test_run_budget_is_used_up_exactly_at_the_limit(tmp_path):
    filings, sec = batch(3)
    clock = FakeClock()
    stats = pt.run(filings, out_path=tmp_path / "out.csv", cache_dir=tmp_path / "c",
                   fetch=taking(sec, clock, 60), max_minutes=2.0, clock=clock)   # 1st filing = exactly 2.0 min
    assert stats["attempted"] == 1 and stats["stop_reason"] == "time budget"


def test_run_without_a_budget_never_stops_on_time(tmp_path):
    filings, sec = batch(4)
    clock = FakeClock()
    stats = pt.run(filings, out_path=tmp_path / "out.csv", cache_dir=tmp_path / "c",
                   fetch=taking(sec, clock, 1e6), clock=clock)               # absurdly slow SEC
    assert stats["attempted"] == 4 and stats["stop_reason"] == ""


def test_run_reports_which_rule_stopped_it_early(tmp_path):
    filings, _ = batch(5)
    blocked = FakeSEC({pt.index_url(1, f["accession"]): HttpError(403, "u") for f in filings})
    stats = pt.run(filings, out_path=tmp_path / "out.csv", cache_dir=tmp_path / "c", fetch=blocked,
                   max_consecutive_failures=2, max_minutes=1000)
    assert stats["stop_reason"] == "repeated failures" and stats["attempted"] == 2


def patched_main_env(tmp_path, monkeypatch, filings, sec):
    """Point pt.main at temp files and a fake SEC; returns the list of provenance calls."""
    filings_csv = tmp_path / "item202_filings.csv"
    with open(filings_csv, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(filings[0]))
        writer.writeheader()
        writer.writerows(filings)
    logged: list = []
    monkeypatch.setattr(pt, "FILINGS", filings_csv)
    monkeypatch.setattr(pt, "OUT", tmp_path / "press_text_features.csv")
    monkeypatch.setattr(pt, "CACHE_DIR", tmp_path / "cache")
    monkeypatch.setattr(pt, "sec_fetch", sec)
    monkeypatch.setattr(pt, "log_provenance", lambda *a, **k: logged.append(a))
    return logged


def test_main_passes_the_time_budget_to_run(tmp_path, monkeypatch):
    filings, sec = batch(2)
    patched_main_env(tmp_path, monkeypatch, filings, sec)
    seen, real_run = [], pt.run

    def spy(*args, **kwargs):
        seen.append(kwargs["max_minutes"])
        return real_run(*args, **kwargs)

    monkeypatch.setattr(pt, "run", spy)
    pt.main([])                                          # default: 150 minutes, well under the 180-minute job limit
    pt.main(["--max-minutes", "0"])                      # 0 on the command line means no limit
    pt.main(["--max-minutes", "12.5"])
    assert seen == [150.0, None, 12.5]


def test_main_records_an_early_stop_in_the_provenance_notes_and_still_returns(tmp_path, monkeypatch):
    filings, _ = batch(5)
    blocked = FakeSEC({pt.index_url(1, f["accession"]): HttpError(403, "u") for f in filings})
    logged = patched_main_env(tmp_path, monkeypatch, filings, blocked)
    pt.main(["--max-consecutive-failures", "2"])         # returns normally (exit code 0): Actions must still commit
    assert len(logged) == 1
    assert "STOPPED EARLY (repeated failures)" in logged[0][4]
    assert "http_403=2" in logged[0][4]
    assert len(read_out(tmp_path / "press_text_features.csv")) == 2


# ------------------------------------------------- the committed output file
STATUS_FORMAT = re.compile(r"ok|no_exhibit|too_short|error|http_\d{3}")


def test_committed_output_keeps_the_schema_and_is_internally_consistent():
    """data/processed/press_text_features.csv is written by Actions and read by
    src/features.py; whatever run produced it, these must hold. (Skipped on a checkout
    without the file. Row-length rules are not asserted: rows from before the too_short
    rule may legitimately be short.)"""
    if not pt.OUT.exists():
        pytest.skip("no committed press_text_features.csv")
    with open(pt.OUT, newline="", encoding="utf-8") as fh:
        reader = csv.DictReader(fh)
        assert reader.fieldnames == pt.FIELDS
        rows = list(reader)
    assert len({r["accession"] for r in rows}) == len(rows)                   # one row per filing
    for r in rows:
        assert STATUS_FORMAT.fullmatch(r["status"]), r["status"]
        assert r["fetched_at_utc"].endswith("Z") and r["acceptance_utc"].endswith("Z")
        if r["doc_url"]:
            assert r["doc_url"].startswith("https://www.sec.gov/Archives/edgar/data/")
            assert r["accession"].replace("-", "") in r["doc_url"]
            assert r["doc_type"].upper().startswith(("EX-99", "8-K"))
        if r["status"] != "ok":
            assert all(r[col] == "" for col in ["n_words", *pt.TERM_COLUMNS, "ai_terms_total", "ai_rate_per_1k"])
            continue
        counts = [int(r[col]) for col in pt.TERM_COLUMNS]
        assert min(counts) >= 0 and int(r["n_words"]) > 0
        assert int(r["ai_terms_total"]) == sum(counts)
        assert float(r["ai_rate_per_1k"]) == pytest.approx(sum(counts) / int(r["n_words"]) * 1000, abs=1e-6)


# ------------------------------------------------------- course conventions
def test_module_and_every_public_function_and_class_has_a_docstring():
    """The course requires every module and public function to explain what it does and why."""
    tree = ast.parse((ROOT / "collectors" / "press_text.py").read_text(encoding="utf-8"))
    assert ast.get_docstring(tree)
    missing = [node.name for node in tree.body
               if isinstance(node, (ast.FunctionDef, ast.ClassDef))
               and not node.name.startswith("_") and not ast.get_docstring(node)]
    assert missing == []
