#!/bin/sh
# Updates the shop on the VPS: a backup of the database, the code, a new build, then waits until
# the site answers, and goes back to the previous version when it doesn't (below).
#
# Which version goes live:
#   - GitHub Actions (.github/workflows/deploy.yml) logs in with the deploy key (setup-deploy-key.sh)
#     and sends the commit CI passed on as the ssh command. The key's forced command runs this
#     script whatever is asked and leaves the request in $SSH_ORIGINAL_COMMAND: it must be a full
#     commit id (40 hex characters) on origin/main, and the server moves to exactly that commit,
#     never further. When the server is already at it or past it, nothing is done.
#   - By hand: `/opt/kyko/deploy/vps/deploy.sh <commit>` does the same; without an argument it
#     takes the latest origin/main, as it always did (whether CI passed on it is then up to you).
#
# When the site doesn't answer after the update (or the build fails), the previous commit is
# checked out, built and checked the same way, and the script still exits non-zero, so the
# GitHub job fails and the owner sees it. It goes back only when no migration was added or
# changed in between (backend/alembic): a database the new version has migrated stays with it,
# and the script says so loudly. The previous version is then one
# `git reset --keep <commit> && docker compose up -d --build` away (README «Обновление»).
set -eu
# `git merge` below may change this very file while the shell is still reading it: run a copy.
# A copy of an older deploy.sh (the one on the server before an update) ignores the commit asked
# for and takes the latest origin/main: the first update after this file changed works the old way.
if [ "${KYKO_DEPLOY_COPY:-}" != "1" ]; then
  copy=$(mktemp)
  cp "$0" "$copy"
  KYKO_DEPLOY_COPY=1 exec sh "$copy" "$(cd "$(dirname "$0")" && pwd)" "${1:-}"
fi
VPS=$1
WANT=${2:-}
# Through the deploy key the commit is the ssh command (a forced command gets no arguments).
if [ -z "$WANT" ]; then
  WANT=${SSH_ORIGINAL_COMMAND:-}
fi
# Nothing but a full commit id: the command comes from whoever holds the key.
case "$WANT" in
  "") ;;
  *[!0-9a-f]*)
    echo "Not a commit id: only 40 lower-case hex characters are accepted." >&2
    exit 2
    ;;
  *)
    if [ "${#WANT}" -ne 40 ]; then
      echo "Not a full commit id: only 40 lower-case hex characters are accepted." >&2
      exit 2
    fi
    ;;
esac
REPO=$(cd "$VPS/../.." && pwd)
cd "$VPS"

# One update at a time: a second push while the first one builds waits for the next run.
exec 9>/tmp/kyko-deploy.lock
if ! flock -n 9; then
  echo "Another update is running; try again in a few minutes." >&2
  exit 75
fi

DOMAIN=$(grep -E '^DOMAIN=' "$VPS/.env" | head -1 | cut -d= -f2- | tr -d '"'"'"' ')
if [ -z "$DOMAIN" ]; then
  echo "DOMAIN is not set in $VPS/.env" >&2
  exit 1
fi

echo "== version"
cd "$REPO"
before=$(git rev-parse HEAD)
git fetch -q origin main
if [ -n "$WANT" ]; then
  if ! git cat-file -e "$WANT^{commit}" 2>/dev/null ||
    ! git merge-base --is-ancestor "$WANT" origin/main; then
    echo "$WANT is not a commit of origin/main: nothing deployed." >&2
    exit 1
  fi
  if git merge-base --is-ancestor "$WANT" HEAD; then
    echo "The server is already at $(git rev-parse --short "$WANT") or past it" \
      "($(git rev-parse --short HEAD)): nothing to do."
    exit 0
  fi
  target=$WANT
else
  target=$(git rev-parse origin/main)
fi
echo "going from $(git rev-parse --short "$before") to $(git rev-parse --short "$target")"

echo "== backup"
"$VPS/backup.sh" deploy

echo "== code"
git merge --ff-only -q "$target"
after=$(git rev-parse HEAD)
echo "version $(git rev-parse --short "$before") -> $(git rev-parse --short "$after")"

# Builds and starts what is checked out; non-zero when the build or the start failed.
build() {
  cd "$VPS"
  docker compose up -d --build || return 1
  # The Caddyfile is a bind-mounted file: `git merge` replaces it with a new file, while the
  # running Caddy keeps reading the old one, and `up -d` doesn't recreate an unchanged service.
  # Restart Caddy whenever what it reads differs from the repository's copy (this also heals a
  # missed update).
  if ! docker compose exec -T caddy cat /etc/caddy/Caddyfile 2>/dev/null | cmp -s - Caddyfile; then
    echo "Caddyfile changed: restarting caddy"
    docker compose restart caddy || return 1
  fi
  docker image prune -f >/dev/null 2>&1 || true
}

# Waits up to 3 minutes for /api/health, then checks the main pages; non-zero when the site is
# not up, with the containers' state and the app's log.
healthy() {
  cd "$VPS"
  echo "== waiting for https://$DOMAIN"
  i=0
  until curl -fsS -o /dev/null --max-time 10 "https://$DOMAIN/api/health"; do
    i=$((i + 1))
    if [ "$i" -ge 36 ]; then
      echo "The site did not answer for 3 minutes." >&2
      docker compose ps >&2 || true
      docker compose logs --tail 60 app >&2 || true
      return 1
    fi
    sleep 5
  done
  for path in / /catalog /api/products?page_size=1 /api/categories; do
    code=$(curl -s -o /dev/null --max-time 15 -w '%{http_code}' "https://$DOMAIN$path" || true)
    echo "$path $code"
    if [ "$code" != "200" ]; then
      echo "$path answered $code" >&2
      return 1
    fi
  done
}

echo "== build and start"
# Whether the new version was built and started: when the build fails, `up` replaced nothing
# and the old containers are most likely still serving.
built=no
if build; then
  built=yes
  if healthy; then
    echo "== done: $(git -C "$REPO" rev-parse --short "$after") is live on https://$DOMAIN"
    exit 0
  fi
fi

cd "$REPO"
short_before=$(git rev-parse --short "$before")
short_after=$(git rev-parse --short "$after")
echo "!! $short_after did not come up on https://$DOMAIN" >&2
if [ "$before" = "$after" ]; then
  echo "!! There is no earlier version to go back to (the server was already at $short_after)." >&2
  exit 1
fi
if ! git diff --quiet "$before" "$after" -- backend/alembic; then
  echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!" >&2
  echo "!! NOT rolled back: migrations changed between $short_before and $short_after:" >&2
  git diff --stat "$before" "$after" -- backend/alembic >&2 || true
  echo "!! The database may already be migrated, so going back is a decision for a person" >&2
  echo "!! (README «Миграции и откат неудачного деплоя»). $short_after stays checked out." >&2
  if [ "$built" = yes ]; then
    echo "!! It was built and started but does not answer: the site is probably DOWN." >&2
    echo "!! Look at: docker compose logs --tail 200 app" >&2
  else
    echo "!! Its build or start failed, so the running containers were most likely not" >&2
    echo "!! replaced: the old version ($short_before) may still be running." >&2
    echo "!! Check https://$DOMAIN, and see the output of docker compose above." >&2
  fi
  echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!" >&2
  exit 1
fi

echo "== rolling back to $short_before (no migrations changed since)" >&2
# --keep, not --hard: local changes to files the two versions share stop it instead of being lost.
if ! git reset -q --keep "$before"; then
  echo "!! Could not check out $short_before (local changes?): NOT rolled back." >&2
  exit 1
fi
if build && healthy; then
  echo "!! ROLLED BACK: $short_before is live again on https://$DOMAIN; $short_after is NOT." >&2
  echo "!! Fix it on main: the next commit that passes CI is deployed as usual." >&2
else
  echo "!! The rollback to $short_before did not come up either: the site is probably DOWN." >&2
fi
exit 1
