#!/usr/bin/env bash
# Nightly: pictures with the bottle for the decants of new and changed products.
#
#   bash deploy/vps/decants-nightly.sh          # what the timer runs: render + upload, then attach
#   bash deploy/vps/decants-nightly.sh --check  # a dry run: nothing uploaded, nothing written to the database
#
# It is `decants.sh upload` (renders only the products whose photo or the template changed since
# the last run, uploads the new files to R2) followed by `decants.sh attach --apply` (points each
# decant variant at its product's composite). Both are safe to repeat: with nothing changed the
# second night does nothing. A picture set by hand on a variant is kept (attach skips it), and a
# product whose photo is not a lone bottle on white keeps the generic atomizer picture (it is
# listed in /opt/kyko-decants/report.md). A second run while one is going is refused (flock).
set -euo pipefail
cd "$(dirname "$0")"
LOCK=/var/lock/kyko-decants.lock
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "$(date -Is) another decants run is going; leaving it alone"
  exit 0
fi
say() { echo "$(date -Is) $*"; }

if [ "${1:-}" = "--check" ]; then
  say "check: render (nothing uploaded)"
  nice -n 10 bash ./decants.sh render
  say "check: attach, dry run (nothing written)"
  bash ./decants.sh attach
  say "check done"
  exit 0
fi

say "render + upload"
nice -n 10 ionice -c3 bash ./decants.sh upload
say "attach"
bash ./decants.sh attach --apply
say "done"
