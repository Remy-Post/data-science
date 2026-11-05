#!/bin/bash
# One-time (idempotent) setup of the Oracle box for earnings.remypost.me. Run from the Mac:
#     deploy/vm-setup.sh
# 1. directories: ~/sites/earnings/{releases,data} (served) and ~/earnings/{src,sock,npm-cache} (work)
# 2. ~/bin/publish-earnings and ~/bin/build-earnings
# 3. the "earnings-relay" container (socat on the n8n_default network): TCP 8765 -> ~/earnings/sock/api.sock,
#    the unix socket the Mac's reverse SSH tunnel creates (deploy/tunnel.sh)
# 4. the "# BEGIN earnings ... # END earnings" block in ~/n8n/caddy/Caddyfile (backed up first; validated;
#    restored if Caddy rejects it), then a Caddy reload
set -euo pipefail
cd "$(dirname "$0")"
source ./config.sh

echo "== directories and scripts"
"${SSH[@]}" "$BOX" "mkdir -p $BOX_SITE/releases $BOX_SITE/data $BOX_WORK/src $BOX_WORK/sock $BOX_WORK/npm-cache ~/bin && chmod 700 $BOX_WORK/sock"
for f in publish-earnings build-earnings; do
  "${SSH[@]}" "$BOX" "cat > ~/bin/$f.tmp && chmod 755 ~/bin/$f.tmp && mv ~/bin/$f.tmp ~/bin/$f" < "vm/$f"
done

echo "== relay container"
"${SSH[@]}" "$BOX" "bash -s" <<REMOTE
set -euo pipefail
docker rm -f earnings-relay >/dev/null 2>&1 || true
docker run -d --name earnings-relay --restart unless-stopped --network n8n_default \
  --user "\$(id -u):\$(id -g)" --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 64m --pids-limit 256 \
  -v $BOX_WORK/sock:/sock \
  alpine/socat:latest -d TCP-LISTEN:$API_PORT,fork,reuseaddr,max-children=64 UNIX-CONNECT:/sock/api.sock >/dev/null
docker ps --filter name=earnings-relay --format '{{.Names}} {{.Status}}'
REMOTE

echo "== Caddy block"
"${SSH[@]}" "$BOX" "cat > /tmp/Caddyfile.earnings" < vm/Caddyfile.earnings
"${SSH[@]}" "$BOX" "bash -s" <<'REMOTE'
set -euo pipefail
CF=~/n8n/caddy/Caddyfile
BAK="$CF.bak-earnings-$(date -u +%Y%m%d-%H%M%S)"
cp -p "$CF" "$BAK"
python3 - "$CF" /tmp/Caddyfile.earnings <<'PY'
import re, sys
cf, block = sys.argv[1], open(sys.argv[2]).read().rstrip("\n") + "\n"
text = open(cf).read()
pattern = re.compile(r"^# BEGIN earnings\b.*?^# END earnings[^\n]*\n?", re.S | re.M)
text = pattern.sub("", text).rstrip("\n") + "\n\n" + block
with open(cf, "w") as f:          # same inode: the container bind-mounts the directory
    f.write(text)
PY
if ! docker exec n8n-caddy-1 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/tmp/caddy-validate.log 2>&1; then
  cat "$BAK" > "$CF"
  tail -20 /tmp/caddy-validate.log >&2
  echo "Caddy rejected the block; the previous Caddyfile is restored ($BAK)" >&2
  exit 1
fi
docker exec n8n-caddy-1 caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
ls -1t ~/n8n/caddy/Caddyfile.bak-earnings-* | tail -n +6 | xargs -r rm -f
echo "Caddy reloaded (backup: $BAK)"
REMOTE
echo "done: next deploy/publish-web.sh, then deploy/mac-setup.sh"
