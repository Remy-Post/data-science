"""Write the OpenAPI document of API v1 to app/api/v1/openapi.json (checked in).

    .venv/bin/python -m app.api.v1.schema          # rewrite the file
    .venv/bin/python -m app.api.v1.schema --check  # exit 1 when the file is stale

The web app generates its TypeScript types from this file; tests/test_app_api_v1.py fails when it is
stale. It describes only /api/v1 (the V0 endpoints are not part of the contract).
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from fastapi import FastAPI

from .router import create_router

PATH = Path(__file__).with_name("openapi.json")


def build_openapi() -> dict:
    app = FastAPI(title="Earnings API v1", version="1.0.0", docs_url=None, redoc_url=None, openapi_url=None,
                  description="Read-only data for the earnings-day site. Moves, errors and implied moves are "
                              "fractions of the price: 0.062 = 6.2 %. Dates are YYYY-MM-DD, times UTC.")
    app.include_router(create_router(), prefix="/api/v1")
    return app.openapi()


def render() -> str:
    return json.dumps(build_openapi(), indent=2, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    text = render()
    if "--check" in argv:
        if not PATH.exists() or PATH.read_text(encoding="utf-8") != text:
            print(f"{PATH} is stale: run python -m app.api.v1.schema", file=sys.stderr)
            return 1
        return 0
    PATH.write_text(text, encoding="utf-8")
    print(PATH)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
