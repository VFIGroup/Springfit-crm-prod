#!/usr/bin/env bash
# Deploy the latest code from GitHub (main). Run on the server:
#
#   bash /srv/vfi-crm/deploy/deploy.sh            # latest main
#   bash /srv/vfi-crm/deploy/deploy.sh 4c10098    # a specific commit (e.g. to roll back)
#
# Pulls the code, installs dependencies, builds the frontend into a new folder and swaps it in
# (so visitors never see a half-built site), then restarts the API without dropping requests.
set -euo pipefail

APP_DIR=/srv/vfi-crm
BRANCH=main
TARGET=${1:-origin/${BRANCH}}

step() { printf '\n==> %s\n' "$*"; }
cd "$APP_DIR"

if [ ! -f backend/.env ]; then
  echo "backend/.env is missing. Create it first (see deploy/README.md)." >&2
  exit 1
fi

step "Code: ${TARGET}"
git fetch --quiet origin "$BRANCH"
# The server never holds local edits (secrets live in git-ignored .env files), so match GitHub exactly.
git reset --hard "$TARGET"
git log -1 --format='%h %s (%cr)'

step "Backend dependencies"
(cd backend && npm ci --omit=dev --no-audit --no-fund)

step "Frontend build"
(
  cd frontend
  npm ci --no-audit --no-fund
  npx vite build --outDir dist.next --emptyOutDir
  rm -rf dist.previous
  if [ -d dist ]; then mv dist dist.previous; fi
  mv dist.next dist
)

step "Restart API"
pm2 startOrReload backend/ecosystem.config.cjs --update-env
pm2 save >/dev/null

step "Health check"
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS http://127.0.0.1:5050/health; then
    echo
    echo "Deployed."
    exit 0
  fi
  sleep 2
done
echo "The API didn't come up. Check: pm2 logs vfi-crm-api --lines 50" >&2
exit 1
