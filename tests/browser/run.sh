#!/usr/bin/env bash
# End-to-end test of a clean setup in a throwaway Home Assistant on this machine.
#
#   run.sh <component dir> [cache dir]
#
# <component dir> is custom_components/vacation_light or the custom_components folder above it.
# [cache dir] keeps the venv and node_modules between runs (default: a folder in the temp directory).
# Environment: CHROME (browser binary), PYTHON (3.14), HOMES=ordinary,tiny,tiny-sensor,odd,nothing,upgrade,
# STEPS=a,b,... (an unknown name is an error), OLD=<component from before the floor plan editor, for "upgrade">
# Exit code: that of the browser script, or 2 if something does not install.
set -euo pipefail

HA_VERSION=2026.12.3
PUPPETEER_VERSION=26.3.0
here=$(cd "$(dirname "$0")" && pwd)

die() { echo "run.sh: $*" >&2; exit 2; }

[ $# -ge 1 ] || die "usage: run.sh <component dir> [cache dir]"
component=$(cd "$1" && pwd) || die "no such directory: $1"
[ -f "$component/manifest.json" ] || component="$component/vacation_light"
[ -f "$component/manifest.json" ] || die "no manifest.json in $1"

tmp=${TMPDIR:-/tmp}
work=$(mktemp -d "${tmp%/}/vl-e2e.XXXXXX")
cache=${2:-${tmp%/}/vl-e2e-cache}
mkdir -p "$cache" "$work/pids"
cache=$(cd "$cache" && pwd)
echo "work: $work"
echo "cache: $cache"

# Only processes that this run has started carry its directory in their command line.
cleanup() {
  local file pid
  for file in "$work"/pids/*; do
    [ -f "$file" ] || continue
    pid=$(cat "$file")
    if ps -ww -p "$pid" -o command= | grep -qF "$work"; then
      echo "stopping leftover process $pid ($(basename "$file"))" >&2
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
      kill -9 "$pid" 2>/dev/null || true
    fi
  done
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

trap 'die "the environment is broken"' ERR
export UV_CACHE_DIR="$cache/uv"
venv="$cache/venv-$HA_VERSION"
[ -x "$venv/bin/python" ] || uv venv -q -p "${PYTHON:-3.14}" "$venv"
uv pip install -q --python "$venv/bin/python" "homeassistant==$HA_VERSION"
# Home Assistant would install what integrations need while it runs. Do it before, so that the start is the same every time.
"$venv/bin/python" -I "$here/requirements.py" >"$work/requirements.txt"
constraints=$("$venv/bin/python" -I -c 'import homeassistant, pathlib; print(pathlib.Path(homeassistant.__file__).parent / "package_constraints.txt")')
uv pip install -q --python "$venv/bin/python" -c "$constraints" -r "$work/requirements.txt"

node_dir="$cache/node-$PUPPETEER_VERSION"
if [ ! -d "$node_dir/node_modules/puppeteer-core" ]; then
  mkdir -p "$node_dir"
  npm install --silent --prefix "$node_dir" --cache "$cache/npm" --ignore-scripts --no-audit --no-fund "puppeteer-core@$PUPPETEER_VERSION"
fi

chrome=${CHROME:-$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium-*/chrome-mac*/"Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" 2>/dev/null | sort -V | tail -1 || true)}
[ -x "$chrome" ] || die "no Chromium found, set CHROME"

# On Linux the script, Home Assistant and the browser share a namespace that has only the loopback
# interface. Home Assistant's discovery needs a route for multicast, which therefore ends there too.
# The empty /run hides the sockets of services that do have a network, such as the name resolver.
# On macOS setup.mjs puts Home Assistant into a sandbox.
offline=()
if [ "$(uname)" = Linux ]; then
  offline=(bwrap --dev-bind / / --tmpfs /run --unshare-user --unshare-net --cap-add CAP_NET_ADMIN --die-with-parent
    sh -c 'ip route add 224.0.0.0/4 dev lo && exec "$@"' sh)
  "${offline[@]}" true || die "cannot start a process without a network, this needs bwrap and ip"
fi

trap - ERR

# The script runs next to node_modules; nothing is written into the repository.
cp "$here/setup.mjs" "$work/setup.mjs"
ln -s "$node_dir/node_modules" "$work/node_modules"
cp -R "$component" "$work/component"
cp -R "$here/invented" "$work/invented"
find "$work/component" "$work/invented" -name __pycache__ -prune -exec rm -rf {} +

# A background job and wait, so that a signal reaches the trap at once.
VL_WORK="$work" VL_VENV="$venv" VL_CHROME="$chrome" ${offline[@]+"${offline[@]}"} node "$work/setup.mjs" &
node_pid=$!
echo "$node_pid" >"$work/pids/node"
status=0
wait "$node_pid" || status=$?
rm -f "$work/pids/node"
echo "exit: $status (logs and screenshots: $work)"
exit "$status"
