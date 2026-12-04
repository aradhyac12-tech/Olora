#!/usr/bin/env bash
# Packages the source for hand-off. Usage: scripts/handoff.sh <name>   (writes /mnt/user-data/outputs/<name>.zip)
set -e; cd "$(dirname "$0")/.."; rm -f apps/api/tests/e2e/zz_*
zip -qr "/mnt/user-data/outputs/${1:-olora-handoff}.zip" . -x 'node_modules/*' '*/node_modules/*' '.git/*' 'dist/*' '*/dist/*' '.env' 'e2e-shots/*'
ls -la "/mnt/user-data/outputs/${1:-olora-handoff}.zip"
