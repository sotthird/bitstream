#!/bin/sh
# Installs a built release as a new user would and checks that it serves, in an empty HOME.
#   packaging/smoke.sh build      (the folder with the archive, SHA256SUMS and install.sh)
# Meant for a clean container, where nothing of the build is present.
set -eu
from=$(cd "$1" && pwd)
HOME=$(mktemp -d)
export HOME
unset XDG_DATA_HOME XDG_CONFIG_HOME XDG_DOWNLOAD_DIR
BITSTREAM_ARCHIVE=$from/bitstream-linux-x64.tar.gz sh "$from/install.sh"
BITSTREAM_PORT=4599 "$HOME/.local/bin/bitstream" --no-browser > "$HOME/log" 2>&1 &
pid=$!
trap 'kill $pid 2>/dev/null || true' EXIT
get() { curl -ksS --max-time 10 "$@"; }
for _ in $(seq 40); do get -f -o /dev/null https://localhost:4599/api/wifi/nodes 2>/dev/null && break; sleep 0.5; done
for path in / /send.html /receive.html /wifi.html /host.js /api/wifi/key; do
  code=$(get -o /dev/null -w '%{http_code}' "https://localhost:4599$path")
  echo "$path $code"
  [ "$code" = 200 ] || { cat "$HOME/log"; exit 1; }
done
[ "$(get -o /dev/null -w '%{http_code}' https://localhost:4599/api/airdrop/status)" = 404 ]
[ "$(get -o /dev/null -w '%{http_code}' --path-as-is https://localhost:4599/%2e%2e/%2e%2e/VERSION)" = 404 ]
key=$(get https://localhost:4599/api/wifi/key | sed 's/.*"key":"\([0-9a-f]*\)".*/\1/')
get -f -X POST "https://localhost:4599/api/wifi/files?name=smoke.txt&size=5&key=$key" --data-binary hello >/dev/null
[ "$(cat "$HOME/Downloads/Bitstream/smoke.txt")" = hello ]
[ ! -e "$HOME/.local/share/bitstream/stats" ]
"$HOME/.local/bin/bitstream" version
"$HOME/.local/bin/bitstream" cert >/dev/null && "$HOME/.local/bin/bitstream" cert remove >/dev/null
kill $pid; wait $pid 2>/dev/null || true
"$HOME/.local/bin/bitstream" uninstall
[ ! -e "$HOME/.local/share/bitstream-app" ]
echo "smoke test passed"
