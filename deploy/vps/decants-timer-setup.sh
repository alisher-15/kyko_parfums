#!/usr/bin/env bash
# Once, on the VPS, as root: installs the nightly decant-pictures timer (systemd).
#   bash /opt/kyko/deploy/vps/decants-timer-setup.sh
# Look afterwards:   systemctl list-timers kyko-decants.timer
#                    journalctl -u kyko-decants.service -n 50 --no-pager
# Run it now:        systemctl start kyko-decants.service      (follow: journalctl -fu kyko-decants)
# Turn it off:       systemctl disable --now kyko-decants.timer
set -euo pipefail
KIT="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
chmod +x "$KIT/decants-nightly.sh" "$KIT/decants.sh"
install -m 0644 "$KIT/systemd/kyko-decants.service" /etc/systemd/system/kyko-decants.service
install -m 0644 "$KIT/systemd/kyko-decants.timer" /etc/systemd/system/kyko-decants.timer
systemctl daemon-reload
systemctl enable --now kyko-decants.timer
echo
systemctl list-timers kyko-decants.timer --no-pager
echo
echo "Installed. Check without changing anything:  bash $KIT/decants-nightly.sh --check"
