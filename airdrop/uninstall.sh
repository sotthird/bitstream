#!/usr/bin/env bash
# Removes what install.sh added: sudo airdrop/uninstall.sh
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 2; }
systemctl stop bitstream-airdrop.service 2>/dev/null
rm -f /etc/systemd/system/bitstream-airdrop.service \
  /etc/polkit-1/rules.d/50-bitstream-airdrop.rules \
  /etc/NetworkManager/conf.d/99-bitstream-airdrop.conf
rm -rf /usr/local/libexec/bitstream-airdrop
systemctl daemon-reload
nmcli general reload conf
if command -v ufw >/dev/null; then
  ufw --force delete allow in on awdl0 to any port 8771 proto tcp >/dev/null 2>&1
  ufw --force delete allow in on awdl0 to any port 5353 proto udp >/dev/null 2>&1
fi
echo "removed"
