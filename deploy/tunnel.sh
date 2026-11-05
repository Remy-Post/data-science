#!/bin/bash
# Reverse SSH tunnel: the box's ~/earnings/sock/api.sock -> this Mac's API on 127.0.0.1:8765.
# Run by launchd (me.remypost.earnings.tunnel, KeepAlive); reconnects forever with a short back-off.
# The stale socket of a dropped session is removed first (sshd will not bind over an existing file).
set -uo pipefail
cd "$(dirname "$0")"
source ./config.sh
SOCK=$BOX_WORK/sock/api.sock
while true; do
  "${SSH[@]}" "$BOX" "rm -f $SOCK" || { sleep 20; continue; }
  echo "$(date -u +%FT%TZ) tunnel up"
  "${SSH[@]}" -N -o ExitOnForwardFailure=yes -o StreamLocalBindMask=0177 \
    -R "$SOCK:127.0.0.1:$API_PORT" "$BOX"
  echo "$(date -u +%FT%TZ) tunnel down (exit $?), retrying in 10 s"
  sleep 10
done
