"""Wrap index.html (an artifact body) in the same skeleton the publisher adds, for local checks."""
import pathlib
here = pathlib.Path(__file__).parent
body = (here / "index.html").read_text()
(here / "_preview.html").write_text(
    '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">'
    '<style>body{margin:0}img{max-width:100%}</style></head><body>' + body + "</body></html>")
