#!/usr/bin/env bash
# Decant pictures for the whole catalog, made on the server and put in R2.
#
#   bash deploy/vps/decants.sh render     # look only: how many products, which are skipped (nothing uploaded)
#   bash deploy/vps/decants.sh upload     # make the pictures and upload them to R2 under decants/ (new keys only)
#   bash deploy/vps/decants.sh create [--product ID|words] [--apply]
#                                         # hidden 3/5/10 ml decants for every perfume (dry run without --apply)
#   bash deploy/vps/decants.sh attach [--product ID|words]
#                                         # dry run: which decant variants would get which picture
#   bash deploy/vps/decants.sh attach --apply [--product ID|words]
#
# The pictures need Chromium, which the site's image doesn't have, so the work is done in a
# throwaway Playwright container that sees the repository read-only; the R2 keys come from
# deploy/vps/.env and never leave the server. Output and manifest: /opt/kyko-decants.
# Uploading writes only new objects (decants/<product id>/<hash>-<ml>.webp); nothing existing is
# touched or deleted, and nothing in the database changes until `attach --apply`.
set -euo pipefail
cd "$(dirname "$0")"
REPO="$(cd ../.. && pwd)"
OUT=/opt/kyko-decants
PW=1.63.0
mode="${1:-}"
shift || true
mkdir -p "$OUT"

# Only the R2 settings go into the container (not the whole .env: its other secrets aren't needed,
# and docker refuses an env file with a stray non-UTF-8 byte anywhere in it).
R2ENV="$(mktemp)"
trap 'rm -f "$R2ENV"' EXIT
chmod 600 "$R2ENV"
grep -a '^R2_' .env | tr -d '\r' > "$R2ENV" || true

run_batch() { # $@ = extra decant_batch.py flags
  docker run --rm --ipc=host \
    --env-file "$R2ENV" \
    -e NODE_PATH=/tmp/pw/node_modules \
    -v "$REPO":/repo:ro -v "$OUT":/out \
    "mcr.microsoft.com/playwright:v${PW}-noble" bash -c "
      set -e
      apt-get update -qq && apt-get install -y -qq python3-pip python3-venv >/dev/null
      python3 -m venv /tmp/venv && /tmp/venv/bin/pip install -q Pillow boto3 pydantic-settings
      npm i --silent --prefix /tmp/pw playwright@${PW}
      cd /repo/backend
      /tmp/venv/bin/python scripts/decant_batch.py --out /out --only-changed $*"
}

case "$mode" in
  render) run_batch --dry-run ;;
  upload) run_batch --upload ;;
  create)
    docker compose exec -T -w /app/backend app python -m app.cli create-decants "$@"
    ;;
  attach)
    docker compose cp "$OUT/manifest.json" app:/tmp/decants-manifest.json
    docker compose exec -T -w /app/backend app python -m app.cli attach-decant-images \
      --composites /tmp/decants-manifest.json "$@"
    ;;
  *) sed -n 2,12p "$0"; exit 1 ;;
esac
