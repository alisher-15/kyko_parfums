#!/bin/sh
# Backup of the database: a compressed dump in $BACKUP_DIR (default /var/backups/kyko). Nightly by
# cron (deploy/vps/README.md), the latest 14 kept:
#   15 3 * * * /opt/kyko/deploy/vps/backup.sh >> /var/log/kyko-backup.log 2>&1
# `backup.sh deploy` (deploy.sh, before every update) writes kyko-deploy-*.dump, the latest 10
# kept apart: a day of many updates must not push the nightly copies out.
set -eu
# The dumps hold every customer's data and password hashes: readable by root only.
umask 077
cd "$(dirname "$0")"
DIR=${BACKUP_DIR:-/var/backups/kyko}
mkdir -p "$DIR"
chmod 700 "$DIR"
if [ "${1:-}" = "deploy" ]; then
  PREFIX="kyko-deploy-"
  KEEP=10
else
  PREFIX="kyko-"
  KEEP=14
fi
FILE="$DIR/$PREFIX$(date +%Y%m%d-%H%M%S).dump"
# The custom format restores with pg_restore, table by table if need be.
docker compose exec -T db pg_dump -U kyko -d kyko -Fc > "$FILE.part"
mv "$FILE.part" "$FILE"
# Nightly names start with the date (kyko-2…), the deploy ones with «deploy».
if [ "$PREFIX" = "kyko-deploy-" ]; then
  ls -1t "$DIR"/kyko-deploy-*.dump | tail -n +$((KEEP + 1)) | xargs -r rm --
else
  ls -1t "$DIR"/kyko-[0-9]*.dump | tail -n +$((KEEP + 1)) | xargs -r rm --
fi
echo "$(date '+%F %T') backup $FILE ($(du -h "$FILE" | cut -f1))"

# Off-site copies of the nightly dump (deploy/vps/README.md «Копии вне сервера»): encrypted with
# the passphrase in $OFFSITE_PASSPHRASE_FILE and uploaded by rclone to every remote in
# $OFFSITE_REMOTE (deploy/vps/.env, space-separated, e.g. "gdrive:kyko-backups r2:bucket/kyko-backups"),
# copies older than $OFFSITE_KEEP_DAYS removed there. The dump holds customers' personal data, so
# it never leaves the server unencrypted. One remote failing doesn't stop the others.
setting() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1; }
REMOTES=${OFFSITE_REMOTE:-$(setting OFFSITE_REMOTE)}
[ -n "$REMOTES" ] && [ "$PREFIX" = "kyko-" ] || exit 0
PASS=${OFFSITE_PASSPHRASE_FILE:-$(setting OFFSITE_PASSPHRASE_FILE)}
PASS=${PASS:-/root/.kyko-backup-passphrase}
KEEP_DAYS=${OFFSITE_KEEP_DAYS:-$(setting OFFSITE_KEEP_DAYS)}
KEEP_DAYS=${KEEP_DAYS:-30}
if [ ! -s "$PASS" ]; then
  echo "$(date '+%F %T') off-site copy NOT made: no passphrase in $PASS (offsite-setup.sh)" >&2
  exit 1
fi
SEALED="$FILE.gpg"
gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$PASS" \
  --symmetric --cipher-algo AES256 -o "$SEALED" "$FILE"
FAILED=0
for REMOTE in $REMOTES; do
  if rclone copy "$SEALED" "$REMOTE"; then
    rclone delete --min-age "${KEEP_DAYS}d" --include "kyko-*.dump.gpg" "$REMOTE" || true
    echo "$(date '+%F %T') off-site copy $REMOTE/$(basename "$SEALED")"
  else
    echo "$(date '+%F %T') off-site copy FAILED ($REMOTE)" >&2
    FAILED=1
  fi
done
rm -f -- "$SEALED"
exit "$FAILED"
