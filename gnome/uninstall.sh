#!/usr/bin/env bash
# Removes the AirDrop tile: gnome/uninstall.sh
set -uo pipefail
uuid=bitstream-airdrop@bitstream
gnome-extensions disable "$uuid" 2>/dev/null
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid"
echo "removed"
