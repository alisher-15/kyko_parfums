#!/bin/sh
# One-time setup of the off-site copy of the nightly backup on Google Drive (deploy/vps/README.md
# «Копия на Google Диске»). Run on the server as root:
#   deploy/vps/offsite-setup.sh   (asks for what `rclone authorize` printed on your computer; or pass it)
# rclone 1.6x prints the token JSON ({"access_token":…}); newer ones print a base64 block between
# «Paste the following into your remote machine --->» and «<---End paste». Either works.
# It installs rclone and gpg, makes the encryption passphrase, adds the «gdrive» remote with the
# drive.file scope (rclone sees only the files it made itself, nothing else on the Drive), adds
# the «r2» remote from the R2_* keys in .env when they are set, writes OFFSITE_REMOTE in .env
# and makes a first backup to check it all.
set -eu
cd "$(dirname "$0")"
ANSWER=${1:-}
if [ -z "$ANSWER" ]; then
  echo "Вставьте ключ, который показал rclone authorize на компьютере (длинная строка между --->"
  echo "и <---End paste), и нажмите Enter:"
  read -r ANSWER
fi
[ -n "$ANSWER" ] || { echo "Нет ключа: rclone authorize \"drive\" \"eyJzY29wZSI6ImRyaXZlLmZpbGUifQ\"" >&2; exit 1; }
case "$ANSWER" in
  "{"*) TOKEN=$ANSWER ;;
  *) TOKEN=$(printf %s "$ANSWER" | tr -d ' \n' | base64 -d | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') ;;
esac
PASS=/root/.kyko-backup-passphrase

# rclone from Ubuntu's own archive (signed by apt; 1.60 on 24.04 knows Drive's drive.file scope and
# R2), never a script piped from the internet into a root shell. A server that already has rclone
# (an earlier setup) keeps it.
if ! command -v gpg >/dev/null || ! command -v rclone >/dev/null; then
  apt-get update -q
  command -v gpg >/dev/null || apt-get install -y gnupg
  command -v rclone >/dev/null || apt-get install -y rclone
fi

if [ ! -s "$PASS" ]; then
  (umask 077; openssl rand -base64 32 > "$PASS")
  echo "Новый пароль шифрования копий (сохраните его в менеджере паролей, без него копию не открыть):"
  cat "$PASS"
fi

# Written straight into rclone.conf: `rclone config create … token=` still starts the browser
# sign-in on a server, where there is no browser.
CONF=$(rclone config file | tail -n 1)
mkdir -p "$(dirname "$CONF")"
rclone config delete gdrive 2>/dev/null || true
(umask 077; printf '\n[gdrive]\ntype = drive\nscope = drive.file\ntoken = %s\n' "$TOKEN" >> "$CONF")
rclone mkdir gdrive:kyko-backups
REMOTES="gdrive:kyko-backups"

# The second copy goes to Cloudflare R2 with the keys the shop already has for photos (.env),
# under kyko-backups/ in OFFSITE_R2_BUCKET (default: R2_BUCKET). Encrypted like the Drive copy.
setting() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1; }
if [ -n "$(setting R2_ENDPOINT)" ] && [ -n "$(setting R2_ACCESS_KEY_ID)" ]; then
  BUCKET=$(setting OFFSITE_R2_BUCKET)
  BUCKET=${BUCKET:-$(setting R2_BUCKET)}
  rclone config create r2 s3 provider=Cloudflare endpoint="$(setting R2_ENDPOINT)" \
    access_key_id="$(setting R2_ACCESS_KEY_ID)" secret_access_key="$(setting R2_SECRET_ACCESS_KEY)" \
    no_check_bucket=true --non-interactive >/dev/null
  REMOTES="$REMOTES r2:$BUCKET/kyko-backups"
else
  echo "R2 не настроен в .env: копия будет только на Google Диске."
fi

sed -i '/^OFFSITE_REMOTE=/d' .env
echo "OFFSITE_REMOTE=$REMOTES" >> .env

./backup.sh
for R in $REMOTES; do echo "== $R"; rclone ls "$R"; done
echo "Готово: каждую ночь зашифрованная копия уходит в: $REMOTES"
