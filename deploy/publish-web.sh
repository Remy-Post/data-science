#!/bin/bash
# Build and publish the site ON THE ORACLE BOX. Run from the Mac:   deploy/publish-web.sh
# Uploads the committed sources of app/web (no node_modules, no dist) to ~/earnings/src/web, then runs
# ~/bin/build-earnings there: npm ci + npm run build in a Node container, published as a new release.
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/config.sh
[ -f app/web/package-lock.json ] || { echo "app/web/package-lock.json missing" >&2; exit 1; }
echo "== upload app/web"
# The box has no checkout: the footer shows this commit (git-ignored file). "-dirty" marks uncommitted changes.
build_commit="$(git rev-parse --short HEAD)"
if [ -n "$(git status --porcelain)" ]; then build_commit="$build_commit-dirty"; fi
echo "$build_commit" > app/web/.build-commit
COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -C app/web --exclude ./node_modules --exclude ./dist --exclude ./.vite --exclude ./.shots --exclude ./.shots-build --exclude ./test-results --exclude ./playwright-report -czf - . |
  "${SSH[@]}" "$BOX" "rm -rf $BOX_WORK/src/web.new && mkdir -p $BOX_WORK/src/web.new && tar -xz -C $BOX_WORK/src/web.new --no-same-owner && rm -rf $BOX_WORK/src/web && mv $BOX_WORK/src/web.new $BOX_WORK/src/web"
echo "== build on the box ($NODE_IMAGE)"
"${SSH[@]}" "$BOX" "~/bin/build-earnings $NODE_IMAGE"
