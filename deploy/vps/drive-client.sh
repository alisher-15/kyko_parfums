#!/bin/sh
# Moves the «gdrive» rclone remote of the off-site backups (offsite-setup.sh) to the shop's own
# Google OAuth client. rclone's shared client_id is being retired, and once it stops working the
# nightly copies to Google Drive would stop with it (deploy/vps/README.md «Свой ключ Google»).
# Run on the server as root:
#   deploy/vps/drive-client.sh <client_id> <client_secret>
# It prints the command to run on your computer (`rclone authorize` with the same client and the
# drive.file scope), asks for what that command printed, rewrites the [gdrive] section of
# rclone.conf with the client and the new token, and lists the backups on the Drive to check it.
set -eu
cd "$(dirname "$0")"
CLIENT_ID=${1:-}
CLIENT_SECRET=${2:-}
if [ -z "$CLIENT_ID" ] || [ -z "$CLIENT_SECRET" ]; then
  echo "usage: $0 <client_id> <client_secret>" >&2
  exit 1
fi
command -v rclone >/dev/null || { echo "rclone не установлен: сначала offsite-setup.sh" >&2; exit 1; }

BLOB=$(printf '{"scope":"drive.file","client_id":"%s","client_secret":"%s"}' "$CLIENT_ID" "$CLIENT_SECRET" \
  | base64 | tr -d '\n')
echo "1. На своём компьютере (Mac) выполните и войдите в Google как владелец Диска магазина:"
echo
echo "   rclone authorize \"drive\" \"$BLOB\""
echo
echo "2. Вставьте сюда то, что он показал (длинная строка между ---> и <---End paste,"
echo "   или JSON {\"access_token\":…}), и нажмите Enter:"
read -r ANSWER
[ -n "$ANSWER" ] || { echo "Нет ключа" >&2; exit 1; }
case "$ANSWER" in
  "{"*) TOKEN=$ANSWER ;;
  *) TOKEN=$(printf %s "$ANSWER" | tr -d ' \n' | base64 -d | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') ;;
esac

# Written straight into rclone.conf, like offsite-setup.sh: `rclone config create/update … token=`
# starts a browser sign-in on a server, where there is no browser.
CONF=$(rclone config file | tail -n 1)
cp -p "$CONF" "$CONF.bak"
rclone config delete gdrive
(umask 077; printf '\n[gdrive]\ntype = drive\nclient_id = %s\nclient_secret = %s\nscope = drive.file\ntoken = %s\n' \
  "$CLIENT_ID" "$CLIENT_SECRET" "$TOKEN" >> "$CONF")

# With the drive.file scope an app sees only the files it made itself, so the new client doesn't
# see the folder the shared client made: it makes its own «kyko-backups» (the old one, with the
# copies made before, stays on the Drive and can be deleted there by hand after a month).
if rclone mkdir gdrive:kyko-backups && ./backup.sh && rclone ls gdrive:kyko-backups; then
  rm -f "$CONF.bak"
  echo "Готово: копии идут через собственный ключ Google."
else
  echo "Не получилось прочитать Диск с новым ключом: верну прежнюю настройку." >&2
  mv "$CONF.bak" "$CONF"
  exit 1
fi
