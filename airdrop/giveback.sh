#!/usr/bin/env bash
# Hand the Wi-Fi card back to NetworkManager. The service runs this however it stops;
# it is also safe to run by hand: sudo bash airdrop/giveback.sh
# Every step runs even if an earlier one fails.
[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 2; }
trap '' INT TERM HUP PIPE

IF=${WIFI_IFACE:-}
for d in /sys/class/net/*/phy80211; do
  [ -n "$IF" ] && break
  name=$(basename "$(dirname "$d")")
  case "$name" in mon0 | awdlibss0) ;; *) IF=$name ;; esac
done
[ -n "$IF" ] || { echo "giveback: no Wi-Fi card found" >&2; exit 1; }

connected() { nmcli -g GENERAL.STATE device show "$IF" 2>/dev/null | grep -q '^100'; }
wait_connected() { for _ in $(seq 30); do connected && return 0; sleep 1; done; return 1; }

for dev in awdl0 mon0 awdlibss0; do ip link delete "$dev" 2>/dev/null; done
if iw dev "$IF" info 2>/dev/null | grep -q 'type IBSS'; then
  ip link set "$IF" down
  iw dev "$IF" set type managed
fi
sysctl -qw "net.ipv6.conf.$IF.disable_ipv6=0"
ip link set "$IF" up
nmcli device set "$IF" managed yes || echo "giveback: 'managed yes' failed" >&2

if ! wait_connected; then
  echo "giveback: not connected yet; restarting NetworkManager"
  systemctl restart NetworkManager
  sleep 3
  nmcli device set "$IF" managed yes
  wait_connected || { echo "giveback: WI-FI IS NOT CONNECTED" >&2; exit 1; }
fi
echo "giveback: Wi-Fi is connected"
exit 0
