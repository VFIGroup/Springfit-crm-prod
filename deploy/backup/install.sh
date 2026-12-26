#!/usr/bin/env bash
# Turns on the automatic backups on the server (docs/backups.md → Setting it up). Run it again
# after changing a file in this folder. Remove with: bash install.sh --remove
#
#   bash /srv/vfi-crm/deploy/backup/install.sh
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
UNITS=/etc/systemd/system
FILES=(vfi-backup.service vfi-backup.timer vfi-restore-test.service vfi-restore-test.timer)
TIMERS=(vfi-backup.timer vfi-restore-test.timer)

if [ "${1:-}" = "--remove" ]; then
  sudo systemctl disable --now "${TIMERS[@]}"
  for file in "${FILES[@]}"; do sudo rm -f "$UNITS/$file"; done
  sudo systemctl daemon-reload
  echo "The backup timers are gone. Backups already in S3 and on this server are untouched."
  exit 0
fi

# Nothing is switched on until the keys, tools and bucket are right.
(cd "$HERE/../../backend" && NODE_ENV=production node scripts/backup.js check)

for file in "${FILES[@]}"; do sudo install -m 644 "$HERE/$file" "$UNITS/$file"; done
sudo systemd-analyze verify "${FILES[@]/#/$UNITS/}"
sudo systemctl daemon-reload
sudo systemctl enable --now "${TIMERS[@]}"
systemctl list-timers --no-pager "${TIMERS[@]}"
echo
echo "First backup now:        sudo systemctl start vfi-backup.service"
echo "Then a restore test:     sudo systemctl start vfi-restore-test.service"
echo "What they say:           journalctl -u vfi-backup -u vfi-restore-test -n 50"
