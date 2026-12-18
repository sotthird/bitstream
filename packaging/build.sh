#!/usr/bin/env bash
# Makes one Linux download with Node, the pages and the Wi-Fi server in it: npm run package.
# AirDrop is not part of it; that still installs with sudo airdrop/install.sh.
#
#   NODE_BIN=/path/to/node   use this Node instead of downloading the official one. It must
#                            not depend on the distribution's libraries, or the result will.
#   APPIMAGETOOL=/path       where appimagetool is, if it is not on the PATH.
#   OUT=/path                where to build (default: build/ in the project).
set -euo pipefail
project=$(cd "$(dirname "$0")/.." && pwd)
out=${OUT:-$project/build}
app=$out/Bitstream.AppDir
[ -d "$project/node_modules" ] || { echo "run npm install first" >&2; exit 2; }
cargo build --release --locked --manifest-path "$project/shelf/Cargo.toml"

rm -rf "$app"
mkdir -p "$app/node/bin" "$app/app/shelf/target/release"
if [ -n "${NODE_BIN:-}" ]; then
  cp "$NODE_BIN" "$app/node/bin/node"
else
  version=$(node -p 'process.version')
  case $(uname -m) in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) echo "unsupported: $(uname -m)" >&2; exit 2 ;; esac
  name=node-$version-linux-$arch
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  curl -fsSLo "$work/$name.tar.xz" "https://nodejs.org/dist/$version/$name.tar.xz"
  curl -fsSLo "$work/sums" "https://nodejs.org/dist/$version/SHASUMS256.txt"
  (cd "$work" && grep " $name.tar.xz\$" sums | sha256sum -c -)
  tar -xJf "$work/$name.tar.xz" -C "$work"
  cp "$work/$name/bin/node" "$app/node/bin/node"
  cp "$work/$name/LICENSE" "$app/node/"
fi

cp -a "$project"/{package.json,tsconfig.json,vite.config.ts,LICENSE,src,server,node_modules} "$project"/*.html "$app/app/"
rm -rf "$app"/app/node_modules/{.vite,.vite-temp}
cp "$project/shelf/target/release/bitstream-shelf" "$app/app/shelf/target/release/"
cp "$project/packaging/"{AppRun,bitstream.desktop,bitstream.svg} "$app/"
chmod +x "$app/AppRun"

tool=${APPIMAGETOOL:-$(command -v appimagetool || true)}
if [ -n "$tool" ]; then
  "$tool" "$app" "$out/Bitstream-$(uname -m).AppImage"
  echo "made $out/Bitstream-$(uname -m).AppImage"
else
  echo "made $app (run $app/AppRun). For a single file, install appimagetool and run this again."
fi
