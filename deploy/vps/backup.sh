#!/bin/sh
# Backup of the database: a compressed dump in $BACKUP_DIR (default /var/backups/kyko). Nightly by
# cron (deploy/vps/README.md), the latest 14 kept:
#   15 3 * * * /opt/kyko/deploy/vps/backup.sh >> /var/log/kyko-backup.log 2>&1
# `backup.sh deploy` (deploy.sh, before every update) writes kyko-deploy-*.dump, the latest 10
# kept apart: a day of many updates must not push the nightly copies out.
#
# When a nightly backup fails (the dump, the encryption, an off-site copy, or no passphrase while
# OFFSITE_REMOTE is set), the shop's Telegram bot (TELEGRAM_BOT_TOKEN in .env) tells every chat in
# «Получатели Telegram» (table telegram_recipients), and HEALTHCHECK_URL (healthchecks.io style,
# optional) gets <url>/fail; a good night pings <url>. The deploy-time backup alerts nobody: a
# failed one already fails the deploy in GitHub Actions. Alerting is best-effort: it never
# changes the exit code.
set -eu
# The dumps hold every customer's data and password hashes: readable by root only.
umask 077
cd "$(dirname "$0")"
DIR=${BACKUP_DIR:-/var/backups/kyko}
if [ "${1:-}" = "deploy" ]; then
  PREFIX="kyko-deploy-"
  KEEP=10
else
  PREFIX="kyko-"
  KEEP=14
fi
setting() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1 | sed "s/^[\"']//; s/[\"']\$//"; }
REMOTES=${OFFSITE_REMOTE:-$(setting OFFSITE_REMOTE)}
FILE=""
SEALED=""
REASON="непредвиденная ошибка (см. лог)"

log() { echo "$(date '+%F %T') $*"; }

# Sends $1 to every Telegram recipient of the shop. The token goes to curl through its config on
# stdin, so it is never in the process list, the log or an error message.
telegram() {
  token=$(setting TELEGRAM_BOT_TOKEN)
  if [ -z "$token" ]; then
    log "alert NOT sent: no TELEGRAM_BOT_TOKEN in .env" >&2
    return 0
  fi
  chats=$(docker compose exec -T db psql -U kyko -d kyko -Atc \
    "select chat_id from telegram_recipients" 2>/dev/null) || chats=""
  if [ -z "$chats" ]; then
    log "alert NOT sent: no Telegram recipients (or the database did not answer)" >&2
    return 0
  fi
  sent=0
  for chat in $chats; do
    if printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$token" |
      curl -K - -fsS --max-time 15 -o /dev/null \
        --data-urlencode "chat_id=$chat" --data-urlencode "text=$1" 2>/dev/null; then
      sent=$((sent + 1))
    fi
  done
  log "alert sent to $sent Telegram chat(s)"
}

healthcheck() {
  url=$(setting HEALTHCHECK_URL)
  url=${HEALTHCHECK_URL:-$url}
  [ -n "$url" ] || return 0
  curl -fsS --max-time 10 --retry 3 -o /dev/null "${url%/}$1" 2>/dev/null ||
    log "healthcheck ping failed" >&2
}

# Runs on every exit, failed or not: removes half-written files, then reports a nightly result.
finish() {
  status=$?
  set +e
  [ -n "$FILE" ] && rm -f -- "$FILE.part"
  [ -n "$SEALED" ] && rm -f -- "$SEALED"
  if [ "$PREFIX" = "kyko-" ]; then
    if [ "$status" -eq 0 ]; then
      healthcheck ""
    else
      log "backup FAILED: $REASON" >&2
      healthcheck "/fail"
      if [ -n "$REMOTES" ]; then
        telegram "Kyko: ночная копия базы не удалась на $(hostname) ($(date '+%F %T')): $REASON. Подробности: /var/log/kyko-backup.log"
      else
        log "alert NOT sent: OFFSITE_REMOTE is empty (offsite-setup.sh turns alerts on)" >&2
      fi
    fi
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "$DIR"
chmod 700 "$DIR"
FILE="$DIR/$PREFIX$(date +%Y%m%d-%H%M%S).dump"
# The custom format restores with pg_restore, table by table if need be.
REASON="дамп базы не получился"
docker compose exec -T db pg_dump -U kyko -d kyko -Fc > "$FILE.part"
mv "$FILE.part" "$FILE"
REASON="непредвиденная ошибка (см. лог)"
# Nightly names start with the date (kyko-2…), the deploy ones with «deploy». The names are our
# own (no spaces), so ls is safe here.
# shellcheck disable=SC2012
if [ "$PREFIX" = "kyko-deploy-" ]; then
  ls -1t "$DIR"/kyko-deploy-*.dump | tail -n +$((KEEP + 1)) | xargs -r rm --
else
  ls -1t "$DIR"/kyko-[0-9]*.dump | tail -n +$((KEEP + 1)) | xargs -r rm --
fi
log "backup $FILE ($(du -h "$FILE" | cut -f1))"

# Off-site copies of the nightly dump (deploy/vps/README.md «Копии вне сервера»): encrypted with
# the passphrase in $OFFSITE_PASSPHRASE_FILE and uploaded by rclone to every remote in
# $OFFSITE_REMOTE (deploy/vps/.env, space-separated, e.g. "gdrive:kyko-backups r2:bucket/kyko-backups"),
# copies older than $OFFSITE_KEEP_DAYS removed there. The dump holds customers' personal data, so
# it never leaves the server unencrypted. One remote failing doesn't stop the others.
[ -n "$REMOTES" ] && [ "$PREFIX" = "kyko-" ] || exit 0
PASS=${OFFSITE_PASSPHRASE_FILE:-$(setting OFFSITE_PASSPHRASE_FILE)}
PASS=${PASS:-/root/.kyko-backup-passphrase}
KEEP_DAYS=${OFFSITE_KEEP_DAYS:-$(setting OFFSITE_KEEP_DAYS)}
KEEP_DAYS=${KEEP_DAYS:-30}
if [ ! -s "$PASS" ]; then
  REASON="нет пароля шифрования в $PASS, копия вне сервера не сделана"
  log "off-site copy NOT made: no passphrase in $PASS (offsite-setup.sh)" >&2
  exit 1
fi
SEALED="$FILE.gpg"
REASON="шифрование копии не получилось"
gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$PASS" \
  --symmetric --cipher-algo AES256 -o "$SEALED" "$FILE"
FAILED=""
for REMOTE in $REMOTES; do
  if rclone copy "$SEALED" "$REMOTE"; then
    rclone delete --min-age "${KEEP_DAYS}d" --include "kyko-*.dump.gpg" "$REMOTE" || true
    log "off-site copy $REMOTE/$(basename "$SEALED")"
  else
    log "off-site copy FAILED ($REMOTE)" >&2
    FAILED="$FAILED $REMOTE"
  fi
done
[ -z "$FAILED" ] || { REASON="копия вне сервера не ушла:$FAILED"; exit 1; }
