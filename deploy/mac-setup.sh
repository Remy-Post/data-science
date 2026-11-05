#!/bin/bash
# Set up (or refresh) the Mac side of earnings.remypost.me. Run from the working checkout:
#     deploy/mac-setup.sh               clone/refresh the mirror, install packages, (re)load the launchd agents
#     deploy/mac-setup.sh --packages-only    only reinstall the mirror's Python packages (used by sync.sh)
#     deploy/mac-setup.sh --uninstall   unload and remove the launchd agents (the mirror stays)
#
# The API serves a dedicated clone of origin/main (the "mirror", $MIRROR), never the working checkout, so
# the site shows what the scheduled jobs committed without anyone pulling, and Runs jobs cannot touch work
# in progress. Its .env is a link to the working checkout's .env (API keys + APP_RUN_TOKEN).
# Agents (~/Library/LaunchAgents, logs in ~/Library/Logs/earnings):
#   me.remypost.earnings.api     uvicorn app.api.server:app on 127.0.0.1:8765        (always running)
#   me.remypost.earnings.tunnel  deploy/tunnel.sh: reverse SSH tunnel to the box     (always running)
#   me.remypost.earnings.sync    deploy/sync.sh: mirror -> origin/main, push the offline copy (every 5 min)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
source "$HERE/config.sh"
ENV_FILE="${EARNINGS_ENV_FILE:-$HOME/Projects/Data Science/.env}"
AGENTS=(api tunnel sync)
LA="$HOME/Library/LaunchAgents"
GUI="gui/$(id -u)"

packages() {
  cd "$MIRROR"
  [ -x .venv/bin/python ] || uv venv -q --python "$(cat .python-version)" .venv
  local app
  app=$(.venv/bin/python -c 'import tomllib; print(" ".join(tomllib.load(open("pyproject.toml","rb"))["dependency-groups"]["app"]))')
  # shellcheck disable=SC2086
  uv pip install -q --python .venv/bin/python --only-binary :all: -r requirements.txt $app
}

unload() {
  for a in "${AGENTS[@]}"; do
    launchctl bootout "$GUI/me.remypost.earnings.$a" 2>/dev/null || true
  done
}

plist() {   # label, keepalive|interval:N, program args...
  local label=$1 mode=$2; shift 2
  {
    printf '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    printf '<plist version="1.0">\n<dict>\n  <key>Label</key><string>%s</string>\n  <key>ProgramArguments</key>\n  <array>\n' "$label"
    for a in "$@"; do printf '    <string>%s</string>\n' "$a"; done
    printf '  </array>\n  <key>WorkingDirectory</key><string>%s</string>\n' "$MIRROR"
    printf '  <key>EnvironmentVariables</key>\n  <dict>\n    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>\n  </dict>\n'
    printf '  <key>RunAtLoad</key><true/>\n'
    if [ "$mode" = keepalive ]; then
      printf '  <key>KeepAlive</key><true/>\n  <key>ThrottleInterval</key><integer>10</integer>\n'
    else
      printf '  <key>StartInterval</key><integer>%s</integer>\n' "${mode#interval:}"
    fi
    printf '  <key>ProcessType</key><string>Background</string>\n'
    printf '  <key>StandardOutPath</key><string>%s/%s.log</string>\n  <key>StandardErrorPath</key><string>%s/%s.log</string>\n' \
      "$LOGS" "${label##*.}" "$LOGS" "${label##*.}"
    printf '</dict>\n</plist>\n'
  } > "$LA/$label.plist"
  plutil -lint -s "$LA/$label.plist"
}

case "${1:-}" in
  --packages-only) packages; exit 0 ;;
  --uninstall) unload; for a in "${AGENTS[@]}"; do rm -f "$LA/me.remypost.earnings.$a.plist"; done; echo "agents removed"; exit 0 ;;
esac

echo "== mirror: $MIRROR"
if [ ! -d "$MIRROR/.git" ]; then
  mkdir -p "$(dirname "$MIRROR")"
  git clone -q --branch main "$REPO_URL" "$MIRROR"
else
  git -C "$MIRROR" fetch -q origin main && git -C "$MIRROR" reset -q --hard origin/main
fi
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE (needs APP_RUN_TOKEN)" >&2; exit 1; }
ln -sfn "$ENV_FILE" "$MIRROR/.env"
echo "== packages"
packages
echo "== launchd agents"
mkdir -p "$LA" "$LOGS"
unload
plist me.remypost.earnings.api keepalive "$MIRROR/.venv/bin/python" -m uvicorn app.api.server:app \
  --host 127.0.0.1 --port "$API_PORT" --no-access-log
plist me.remypost.earnings.tunnel keepalive /bin/bash "$MIRROR/deploy/tunnel.sh"
plist me.remypost.earnings.sync interval:300 /bin/bash "$MIRROR/deploy/sync.sh"
for a in "${AGENTS[@]}"; do
  launchctl bootstrap "$GUI" "$LA/me.remypost.earnings.$a.plist"
done
sleep 3
curl -fsS "http://127.0.0.1:$API_PORT/api/health" && echo
echo "done. Logs: $LOGS"
