#!/usr/bin/env bash
# Installs the AirDrop receiver as a service that Bitstream's AirDrop page can start and stop.
# It never starts on its own. Build first (npm run build:airdrop), then:
#   sudo airdrop/install.sh
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
project=$(dirname "$here")
user=${1:-${SUDO_USER:-}}
[ -n "$user" ] && [ "$user" != root ] && id "$user" >/dev/null 2>&1 || { echo "usage: sudo $0 USER" >&2; exit 2; }
for tool in iw nmcli notify-send; do
  command -v "$tool" >/dev/null || { echo "missing: $tool" >&2; exit 2; }
done
for bin in filin luftlift; do
  [ -x "$here/target/release/$bin" ] || { echo "missing $bin: run npm run build:airdrop first" >&2; exit 2; }
done
iface=${WIFI_IFACE:-}
for d in /sys/class/net/*/phy80211; do
  [ -n "$iface" ] || iface=$(basename "$(dirname "$d")")
done
[ -n "$iface" ] || { echo "no Wi-Fi card found" >&2; exit 2; }

# Where received files go: the folder the pages show. Set BITSTREAM_SHARED to match npm run phone.
shared=${BITSTREAM_SHARED:-$project/shared}
dest=/usr/local/libexec/bitstream-airdrop
systemctl stop bitstream-airdrop.service 2>/dev/null || true
# Everything the service runs as root is root's own copy.
install -d -m 0755 "$dest"
install -m 0755 "$here/target/release/filin" "$here/target/release/luftlift" \
  "$here/airdropd.sh" "$here/giveback.sh" "$dest/"

cat > /etc/NetworkManager/conf.d/99-bitstream-airdrop.conf <<'CONF'
[keyfile]
unmanaged-devices=interface-name:awdl0;interface-name:mon0;interface-name:awdlibss0
CONF
nmcli general reload conf

if command -v ufw >/dev/null; then
  ufw allow in on awdl0 to any port 8771 proto tcp comment 'bitstream airdrop' >/dev/null
  ufw allow in on awdl0 to any port 5353 proto udp comment 'bitstream airdrop' >/dev/null
fi

cat > /etc/systemd/system/bitstream-airdrop.service <<UNIT
[Unit]
Description=Bitstream AirDrop receiver (takes the Wi-Fi card while it runs)
After=NetworkManager.service

[Service]
Environment="RECEIVER_USER=$user" "RECEIVER_NAME=Bitstream" "WIFI_IFACE=$iface"
Environment="OUTPUT_DIR=$shared" "CONFIRM_INCOMING=1"
Environment="BIN_DIR=$dest" "LUFTLIFT_BIN=$dest/luftlift"
ExecStart=/bin/bash $dest/airdropd.sh
ExecStopPost=/bin/bash $dest/giveback.sh
# Keep in step with LIMIT_SECONDS in server/airdrop.ts.
RuntimeMaxSec=180
KillMode=mixed
TimeoutStopSec=120
UNIT

# Lets $user start and stop this one service without a password.
cat > /etc/polkit-1/rules.d/50-bitstream-airdrop.rules <<RULE
polkit.addRule(function(action, subject) {
  if (action.id == "org.freedesktop.systemd1.manage-units" &&
      action.lookup("unit") == "bitstream-airdrop.service" &&
      subject.user == "$user" &&
      (action.lookup("verb") == "start" || action.lookup("verb") == "stop")) {
    return polkit.Result.YES;
  }
});
RULE
systemctl daemon-reload
echo "installed: receiving for $user on $iface into $shared"
