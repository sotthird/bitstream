#!/bin/sh
# Installs Bitstream for you alone, without sudo:
#   curl -fsSL https://github.com/sotthird/bitstream/releases/latest/download/install.sh | sh
# With a download you already have: BITSTREAM_ARCHIVE=/path/to/bitstream-linux-x64.tar.gz sh install.sh
# (SHA256SUMS must be beside it).
set -eu

# All in a function, so that a download cut off half way runs nothing.
main() {
  [ "$(uname -s)" = Linux ] || { echo "Bitstream releases are for Linux." >&2; exit 2; }
  [ "$(uname -m)" = x86_64 ] || { echo "Releases are for x86_64 only so far. See the README to build it." >&2; exit 2; }
  [ "$(id -u)" != 0 ] || { echo "Run this without sudo." >&2; exit 2; }
  command -v openssl >/dev/null || { echo "Install openssl first, for example: sudo apt install openssl" >&2; exit 2; }

  archive=bitstream-linux-x64.tar.gz
  url=https://github.com/sotthird/bitstream/releases/latest/download
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  if [ -n "${BITSTREAM_ARCHIVE:-}" ]; then
    cp "$BITSTREAM_ARCHIVE" "$work/$archive"
    cp "$(dirname "$BITSTREAM_ARCHIVE")/SHA256SUMS" "$work/"
  else
    command -v curl >/dev/null || { echo "Install curl first." >&2; exit 2; }
    echo "Downloading Bitstream…"
    curl -fL --progress-bar -o "$work/$archive" "$url/$archive"
    curl -fsSL -o "$work/SHA256SUMS" "$url/SHA256SUMS"
  fi
  (cd "$work" && grep " $archive\$" SHA256SUMS | sha256sum -c - >/dev/null) || { echo "The download is damaged." >&2; exit 1; }
  tar -xzf "$work/$archive" -C "$work"

  share=${XDG_DATA_HOME:-$HOME/.local/share}
  app=$share/bitstream-app
  if [ -e "$app" ] && [ ! -f "$app/VERSION" ]; then
    echo "$app exists and is not Bitstream. Move it away and try again." >&2
    exit 1
  fi
  mkdir -p "$share/applications" "$HOME/.local/bin"
  rm -rf "$app"
  mv "$work/bitstream" "$app"
  ln -sf "$app/bin/bitstream" "$HOME/.local/bin/bitstream"
  cat > "$share/applications/bitstream.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Bitstream
Comment=Move files between your computer and your phone, with no cloud
Exec="$app/bin/bitstream"
Icon=$app/share/bitstream.svg
Terminal=true
Categories=Network;FileTransfer;
DESKTOP

  echo "Installed Bitstream $(cat "$app/VERSION")."
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) echo "Start it with: bitstream (or from your applications)" ;;
    *) echo "Start it from your applications, or with: $HOME/.local/bin/bitstream" ;;
  esac
}
main
