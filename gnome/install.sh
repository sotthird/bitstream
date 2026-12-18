#!/usr/bin/env bash
# Adds the AirDrop tile to GNOME's top-right menu, for you only (no sudo):
#   gnome/install.sh
# Needs the receiver: npm run build:airdrop && sudo airdrop/install.sh
set -euo pipefail
[ "$(id -u)" != 0 ] || { echo "run without sudo" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
uuid=bitstream-airdrop@bitstream
dest=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid

# Where the installed receiver saves; the project's shared/ folder until it is installed.
shared=$(sed -n 's/.*"OUTPUT_DIR=\([^"]*\)".*/\1/p' /etc/systemd/system/bitstream-airdrop.service 2>/dev/null || true)
shared=${shared:-$(dirname "$here")/shared}

rm -rf "$dest"
mkdir -p "$dest"
cp "$here/$uuid/"{metadata.json,extension.js,state.js,bitstream-airdrop-symbolic.svg} "$dest/"
python3 -I -c 'import json,sys; json.dump({"shared": sys.argv[1]}, open(sys.argv[2], "w"))' "$shared" "$dest/config.json"

# GNOME only finds a new extension at login, so add it to the list it reads then.
enabled=$(gsettings get org.gnome.shell enabled-extensions)
case "$enabled" in
  *"'$uuid'"*) ;;
  "@as []" | "[]") gsettings set org.gnome.shell enabled-extensions "['$uuid']" ;;
  *) gsettings set org.gnome.shell enabled-extensions "${enabled%]}, '$uuid']" ;;
esac
echo "installed: log out and back in to see AirDrop in the top-right menu"
