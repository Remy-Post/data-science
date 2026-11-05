# Shared settings for the deploy scripts (sourced, not run). Nothing secret here.
BOX="${EARNINGS_BOX:-ubuntu@40.233.100.237}"          # the Oracle VM (Caddy, Docker)
BOX_KEY="${EARNINGS_BOX_KEY:-$HOME/.ssh/oci_n8n}"
SSH=(ssh -i "$BOX_KEY" -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=3)
REPO_URL="https://github.com/Remy-Post/data-science.git"
MIRROR="${EARNINGS_MIRROR:-$HOME/.local/share/earnings/repo}"   # the clone the API serves (tracks origin/main)
API_PORT=8765
LOGS="$HOME/Library/Logs/earnings"
# On the box
BOX_SITE=/home/ubuntu/sites/earnings          # releases/, current -> releases/<name>, data/
BOX_WORK=/home/ubuntu/earnings                # src/web (build input), sock/api.sock (tunnel end), npm-cache/
NODE_IMAGE=node:26.13.0-alpine3.24            # same Node as the Mac
