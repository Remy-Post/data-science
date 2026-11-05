#!/bin/bash
# Keep the API's clone at origin/main and push the site's offline copy. Run by launchd every 5 minutes
# (me.remypost.earnings.sync), or by hand: deploy/sync.sh
# 1. fetch; if origin/main moved: hard-reset the mirror (it is never edited by hand), reinstall the
#    Python packages when requirements.txt or pyproject.toml changed, restart the API when app/ or src/ changed
# 2. write snapshot.json + figures (python -m app.api.publish) and upload them to ~/sites/earnings/data
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
source "$HERE/config.sh"
cd "$MIRROR"
before=$(git rev-parse HEAD)
git fetch -q origin main
after=$(git rev-parse origin/main)
if [ "$before" != "$after" ]; then
  changed=$(git diff --name-only "$before" "$after")
  git reset -q --hard "$after"
  git clean -qfd -e .venv -e .env
  if grep -qE '^(requirements\.txt|pyproject\.toml)$' <<<"$changed"; then
    "$MIRROR/deploy/mac-setup.sh" --packages-only
  fi
  if grep -qE '^(app|src)/' <<<"$changed"; then
    launchctl kickstart -k "gui/$(id -u)/me.remypost.earnings.api" || true
  fi
  echo "$(date -u +%FT%TZ) mirror ${before:0:7} -> ${after:0:7}"
fi
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
.venv/bin/python -m app.api.publish --out "$OUT" >/dev/null
COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -C "$OUT" -czf - . | "${SSH[@]}" "$BOX" "D=$BOX_SITE/data; rm -rf \$D.new && mkdir -p \$D.new && tar -xz -C \$D.new --no-same-owner && chmod -R a+rX \$D.new && rm -rf \$D.old && { [ ! -d \$D ] || mv \$D \$D.old; } && mv \$D.new \$D && rm -rf \$D.old"
