# earnings.remypost.me: deployment

The web app (`app/web`, React + TypeScript) is a static site on the Oracle box. Its data comes from the
FastAPI app (`app/api`) on the project Mac, reached through a reverse SSH tunnel. When the Mac is asleep or
offline, the site shows the offline copy it last pushed.

```
browser ──https──> Caddy (n8n-caddy-1, Oracle box)
                     ├─ /            ~/sites/earnings/current  (built on the box by publish-web.sh)
                     ├─ /data/*      ~/sites/earnings/data     (snapshot.json + figures, pushed by sync.sh)
                     └─ /api/*  ──>  earnings-relay:8765 (socat container, n8n_default network)
                                       └─> ~/earnings/sock/api.sock ══ reverse SSH tunnel ══> Mac 127.0.0.1:8765
                                                                                            uvicorn app.api.server
```

| Piece | Where | What |
|---|---|---|
| `vm-setup.sh` | run on the Mac, acts on the box | directories, `~/bin/publish-earnings`, `~/bin/build-earnings`, the `earnings-relay` container, the `# BEGIN earnings … # END earnings` Caddy block (backed up, validated, rolled back on error) |
| `publish-web.sh` | Mac → box | uploads the `app/web` sources, then `~/bin/build-earnings` runs `npm ci && npm run build` in `node:26.13.0-alpine3.24` on the box and publishes `dist/` as a new release (5 kept, `current` symlink) |
| `mac-setup.sh` | Mac | the mirror clone, its venv, and three launchd agents (below) |
| `tunnel.sh` | Mac (launchd) | `ssh -N -R ~/earnings/sock/api.sock:127.0.0.1:8765`, reconnecting forever |
| `sync.sh` | Mac (launchd, every 5 min) | resets the mirror to `origin/main` (restarts the API if `app/` or `src/` changed), then pushes the offline copy |

## The mirror
The API does not serve the working checkout. It serves a dedicated clone of `origin/main` at
`~/.local/share/earnings/repo`, which `sync.sh` hard-resets every 5 minutes. That way the site shows what the
scheduled GitHub jobs committed (predictions, snapshots, prices) without anyone pulling, and a job started
from the Runs page cannot touch work in progress. The mirror's `.env` is a symlink to the working
checkout's `.env`. Never edit files in the mirror: the next sync discards them.

## Run token
Reads are public. Starting, streaming and cancelling jobs need `APP_RUN_TOKEN` from `.env` (at least 32
characters), entered once on the Runs page. It is kept in the browser's sessionStorage only. Without the
variable, runs are disabled. To rotate it, replace the value in `.env` and restart the API:
```bash
launchctl kickstart -k gui/$(id -u)/me.remypost.earnings.api
```
The jobs are fixed in `app/api/jobs.py`. None of them spends an API quota, commits, pushes or writes a
pre-registered prediction. Tests in `tests/test_app_api.py` check this.

## First install
```bash
deploy/vm-setup.sh       # once, or after changing deploy/vm/*
deploy/publish-web.sh    # after every change to app/web
deploy/mac-setup.sh      # once, or after changing deploy/*.sh or the agents
```
DNS: `earnings.academic` A record → 40.233.100.237 at Namecheap (remypost.me). Caddy gets the certificate itself.

## Operating it
```bash
launchctl print gui/$(id -u)/me.remypost.earnings.api | grep -E "state|pid"
tail -f ~/Library/Logs/earnings/{api,tunnel,sync}.log
deploy/sync.sh                     # sync + push the offline copy now
deploy/mac-setup.sh --uninstall    # stop everything on the Mac (the site keeps its offline copy)
```
On the box: `docker logs earnings-relay`, `ls -l ~/sites/earnings/current`, rollback by pointing `current`
at an older release: `ln -sfn releases/<name> ~/sites/earnings/current`.

Local development: run the API with `.venv/bin/python -m uvicorn app.api.server:app --port 8765` and the web app with `npm --prefix app/web run dev` (Vite on 5173, proxying `/api`).
