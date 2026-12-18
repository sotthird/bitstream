#!/usr/bin/env bash
# Makes the release download: build/bitstream-linux-<arch>.tar.gz with Node, the pages, the
# server and the Wi-Fi program in it. It needs nothing installed but openssl to run.
# AirDrop is not part of it (see SECURITY.md).
#
#   NODE_BIN=/path/to/node   use this Node instead of downloading the official one. Only for
#                            trying the build: a distribution's Node needs its own libraries.
#   OUT=/path                where to build (default: build/ in the project).
set -euo pipefail
project=$(cd "$(dirname "$0")/.." && pwd)
cd "$project"
out=${OUT:-$project/build}
app=$out/bitstream
[ -d node_modules ] || { echo "run npm ci first" >&2; exit 2; }
case $(uname -m) in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) echo "unsupported: $(uname -m)" >&2; exit 2 ;; esac
version=$(node -p 'require("./package.json").version')

rm -rf "$app"
mkdir -p "$app"/{bin,lib,share,node/bin}
cargo build --release --locked --manifest-path shelf/Cargo.toml
cp shelf/target/release/bitstream-shelf src/core/bitstream_core.wasm "$app/lib/"
npx vite build --mode release --logLevel warn --outDir "$app/lib/web" --emptyOutDir
npx vite build --mode release --logLevel warn --ssr server/serve.ts --outDir "$out/server" --emptyOutDir
cp "$out/server/serve.js" "$app/lib/serve.mjs"

if [ -n "${NODE_BIN:-}" ]; then
  cp "$NODE_BIN" "$app/node/bin/node"
else
  name=node-$(node -p 'process.version')-linux-$arch
  url=https://nodejs.org/dist/$(node -p 'process.version')
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  curl -fsSLo "$work/$name.tar.xz" "$url/$name.tar.xz"
  curl -fsSLo "$work/sums" "$url/SHASUMS256.txt"
  (cd "$work" && grep " $name.tar.xz\$" sums | sha256sum -c -)
  tar -xJf "$work/$name.tar.xz" -C "$work"
  cp "$work/$name/bin/node" "$app/node/bin/node"
  cp "$work/$name/LICENSE" "$app/node/"
fi

cp packaging/bitstream "$app/bin/"
cp packaging/bitstream.svg "$app/share/"
cp LICENSE "$app/"
echo "$version" > "$app/VERSION"
node packaging/notices.mjs > "$app/THIRD-PARTY-NOTICES.txt"
cat > "$app/SOURCE.txt" <<SOURCE
Bitstream $version is free software under the GNU General Public License, version 3 (LICENSE).
Its source: https://github.com/sotthird/bitstream/tree/v$version
Built from commit $(git rev-parse HEAD 2>/dev/null || echo unknown).
SOURCE

archive=bitstream-linux-$arch.tar.gz
tar -C "$out" --owner=0 --group=0 -czf "$out/$archive" bitstream
(cd "$out" && sha256sum "$archive" > SHA256SUMS)
cp install.sh "$out/"
echo "made $out/$archive ($(du -h "$out/$archive" | cut -f1))"
