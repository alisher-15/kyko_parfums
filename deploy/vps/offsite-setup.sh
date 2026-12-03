#!/bin/sh
# One-time setup of the off-site copy of the nightly backup on Google Drive (deploy/vps/README.md
# «Копия на Google Диске»). Run on the server as root:
#   deploy/vps/offsite-setup.sh '<token JSON printed by `rclone authorize` on your computer>'
# It installs rclone and gpg, makes the encryption passphrase, adds the «gdrive» remote with the
# drive.file scope (rclone sees only the files it made itself, nothing else on the Drive), sets
# OFFSITE_REMOTE in .env and makes a first backup to check it all.
set -eu
cd "$(dirname "$0")"
TOKEN=${1:?usage: offsite-setup.sh '<token JSON from: rclone authorize "drive" "eyJzY29wZSI6ImRyaXZlLmZpbGUifQ">'}
PASS=/root/.kyko-backup-passphrase

command -v gpg >/dev/null || apt-get install -y gnupg
command -v rclone >/dev/null || curl -fsSL https://rclone.org/install.sh | bash

if [ ! -s "$PASS" ]; then
  (umask 077; openssl rand -base64 32 > "$PASS")
  echo "Новый пароль шифрования копий (сохраните его в менеджере паролей, без него копию не открыть):"
  cat "$PASS"
fi

rclone config create gdrive drive scope=drive.file token="$TOKEN" >/dev/null
rclone mkdir gdrive:kyko-backups

grep -q '^OFFSITE_REMOTE=' .env 2>/dev/null || echo 'OFFSITE_REMOTE=gdrive:kyko-backups' >> .env

./backup.sh
rclone ls gdrive:kyko-backups
echo "Готово: каждую ночь копия уходит на Google Диск в папку kyko-backups."
