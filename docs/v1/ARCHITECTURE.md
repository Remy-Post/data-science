# V1 architecture (earnings.remypost.me)

Written on 2026-11-14 from the design book.
Design rules: [app/web/DESIGN.md](../../app/web/DESIGN.md). Design book: `design/book/index.html`.

## Ground rules
- **Never touch the live test.** Do not edit `collectors/`, `src/`, `.github/workflows/options-snapshot.yml`,
  `daily-data.yml`, `sec-collect.yml`, `data/`, `models/`, `config/` or `reports/`. V1 only reads them.
  The site never registers a prediction and never shows model predictions or errors for the 2024-2026
  test split. The moves themselves (what each stock did) are descriptive data and may be shown for every
  year.
- Branch `v1` is the integration branch (main keeps V0 and the daily bot commits). Each workstream works on
  its own branch `v1-<name>` and opens a pull request into `v1`.
- No secrets in code, logs or commits (`.env`, `APP_RUN_TOKEN`).
- Python: the project interpreter is `.venv/bin/python` (3.15, floor
  3.13: no newer-only syntax). Run it with the worktree as cwd.
- Dependencies: pin exact versions, check the current release on npm/PyPI before adding, and add only
  what a task needs. Fewer is better.

## Product map
One website. Routes (React Router, history mode; Caddy already falls back to `/index.html`):

| Route | What it is |
|---|---|
| `/` | The story: a single scrolling page in chapters (opening verdict, the question, the data, the market's guess, the models, the validation, the live test, limits). Each chapter = one sentence that states its finding, one graphic, short prose. |
| `/live` | The ledger: like-for-like scoreboard, every locked prediction with its outcome, what is coming up. |
| `/company/:ticker` | One company: its past earnings-day moves, its live predictions, its implied-move history. |
| `/health` | Pipeline health: sources, freshness, scheduled jobs, coverage. Nav label "Data". (Not `/data`: Caddy serves the offline copy under `/data/*`, so app routes must stay out of that prefix.) |
| `/runs` | Operator page: the token-protected job runner (as V0). Linked from `/health`, not from the main nav. |

Navigation: a slim top bar (wordmark, Story, Live, Data, theme toggle) on every width; no tab bar.

## Build order (foundations first)
| Step | Scope | Ships |
|---|---|---|
| F0 | Web scaffold, tokens, type, layout primitives, app shell, data layer; API v1 contract | nothing public |
| F1 | Chart kit: the seven core charts, tested against real data | nothing public |
| F2 | `/live`, `/company/:ticker`, `/health`, `/runs` at V0 parity or better | deploy (replaces V0) |
| F3 | `/` story page, scroll behaviour | deploy |
| F4 | 3D: implied-move surface and the opening cut, with flat twins | deploy |
| F5 | Hardening, then iteration (target: live by Dec 10) | deploy |

## Web app (`app/web`, rewritten in place)
- Vite 8, React 19.3, TypeScript 7 (strict), React Router 8. Static build, served by Caddy.
- Styling: Tailwind CSS 4 via its Vite plugin. All design tokens are CSS custom properties in
  `src/styles/tokens.css` (light on `:root`, dark under `prefers-color-scheme` and `[data-theme]`),
  mapped into Tailwind with `@theme`. Components use tokens only. The spacing and type scales in
  DESIGN.md are the only values allowed.
- Fonts: Fontsource variable packages, self-hosted (`@fontsource-variable/source-serif-4`,
  `@fontsource-variable/hanken-grotesk`, `@fontsource-variable/jetbrains-mono`), Latin subset,
  `font-display: swap`, the two text faces preloaded.
- Data: TanStack Query. Types generated from the API's OpenAPI schema with `openapi-typescript` into
  `src/api/schema.d.ts` (checked in; a test fails when it is stale). Live API first, static copy under
  `/data/v1/*.json` as fallback, and the UI says which one it is showing and how old it is.
- Charts: `@visx/scale`, `@visx/shape`, `@visx/axis`, `@visx/group` plus `d3-array`, `d3-shape`,
  `d3-delaunay`. Charts are React components in `src/charts/`, pure functions of data + width. No
  other chart library.
- Motion: CSS transitions and scroll-driven CSS first. Add the `motion` package only when a chart
  transition needs it (F3).
- 3D (F4 only): `three` + `@react-three/fiber`, lazy-loaded per graphic.
- Production CSP (deploy/vm/Caddyfile.earnings) is strict: `script-src 'self'`, `style-src 'self'`,
  `font-src 'self'`, `connect-src 'self'`, no inline `<style>`/`<script>`, no remote assets. The build
  must run under it unchanged through F3. Anything F4 needs (workers, WASM) is agreed
  first.
- Layout of `src/`: `api/` (client, schema, hooks), `styles/`, `ui/` (primitives: Page, Plate, Prose,
  Table, Figure, Stat, Nav, ThemeToggle, states), `charts/`, `routes/`, `lib/` (format, dates).
- Tests: Vitest + Testing Library for logic and charts (scale and mark positions against known
  values); Playwright for screenshots at 360, 390, 768, 1024, 1440, 1920 px in both themes and for
  axe checks. `npm run check` = typecheck + lint + unit tests + build.
- Budgets: first-load JavaScript at most 180 kB gzip (no 3D), no layout shift, no horizontal scroll.

## API v1 (`app/api`, additive)
V0's `/api/snapshot` and the runs endpoints stay exactly as they are until V1 replaces the site. New
read-only endpoints live in `app/api/v1/` (FastAPI router mounted at `/api/v1`), with pydantic response
models so the OpenAPI schema is the contract. All are assembled from committed files and never write to the
repository. They are kept in memory and a request never waits for a rebuild (`app/api/v1/cache.py`): the API
builds every payload once when it starts, and a daemon thread refreshes them in the background when the
repository's HEAD commit or the New York date changes, when a payload they are built from was rebuilt, or when a
payload is 5 minutes old (the surface is re-stamped while its own file fingerprint is unchanged). A company
page is not kept warm one by one: it is rebuilt in the request once it is 5 minutes old or no longer built from
the current inputs. A rebuild that fails keeps the last good payload.

| Endpoint | Returns |
|---|---|
| `GET /api/v1/meta` | generated time, commit, source, live-window dates and progress, model list with plain names and freeze dates |
| `GET /api/v1/live` | every locked report (see fields below), the like-for-like scoreboard, the running error by reaction day, the upcoming calendar |
| `GET /api/v1/companies` | universe: ticker, company, tech flag, k-means profile, number of past events, mean past move, whether it reports in the live window |
| `GET /api/v1/companies/{ticker}` | past earnings events (date, session, signed move, abs move, sigma20), price path around the most recent eight events (closes for days -20..+5, indexed to the pre-report close), live predictions, implied-move history from the surface grid |
| `GET /api/v1/events` | the full event field in columnar form (date, ticker index, abs move, tech, split) for the "data" chapter; validation/train only carry labels, test rows carry no outcome-derived fields beyond what `events.csv` + `labels.csv` already publish |
| `GET /api/v1/validation` | regression and classification tables, hypothesis tests, class balance, selected specs, and whatever per-report validation predictions `src.evaluate` already writes (do not recompute models) |
| `GET /api/v1/report` | for the report site (report.remypost.me): validation and the one final test run side by side (regression, classification with confusion counts, hypothesis tests with 95% intervals, robustness), the test-run log row, the tuning grid, k-means (clusters, elbow, companies), feature sets and selected specs; `splits.test` and `run` are null before `src.evaluate --final`. Offline copy: `/data/v1/report.json` |
| `GET /api/v1/surface` | the implied-move grid: tickers x sessions with `h_raw`, `h_norm`, quality tier and null reason (port `design/3d/surface/build_grid.py` into `app/api/v1/surface.py`, keep its rules and tests) |
| `GET /api/v1/health` | the V0 health section, unchanged in meaning |

`/api/v1/live` report fields: ticker, company, report date and session as expected, lock time (earliest
`created_at_utc`), `asof_close_date`, each model's prediction, the implied move at prediction, notes;
plus the outcome: `reaction_day_expected`, `reaction_day_filed` (from the Item 2.02 8-K acceptance time
in `data/raw/sec/item202_filings.csv` when one is on file after the lock), `realized` measured on the
filed day when known, otherwise on the expected day, `realized_basis` ("filing" | "calendar"), and
`status`. Known case: CSCO was expected on Nov 11 after close but filed Nov 12 21:06 UTC, so its
reaction day is Nov 13 (6.2%), not Nov 12 (1.2%). This is display logic only; the official scorer is
not written yet, and the payload says so (`provisional: true`).

Scoreboard: mean absolute error per model and for the implied move computed (a) on the reports that
all of them predicted (`common`, with n) and (b) on each one's own set (`own`, with n). The site
leads with (a).

Static copy: extend `app/api/publish.py` to also write each v1 payload to `<out>/v1/*.json` (one file
per endpoint, one per company). Tests: extend `tests/test_app_api.py` or add `tests/test_app_api_v1.py`
(schema, CSCO case, like-for-like scoring, no test-split leakage, quota-free).

## Deploys
From F2 on, each step that passes its checks is deployed with `deploy/publish-web.sh`.

