#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
#
# Container entrypoint for LUC Analytics: seed a config into the data volume, run the start-up checks,
# optionally hydrate datasets, then serve.
set -eu

CONFIG="${LUC_ANALYTICS_CONFIG:-/data/config.yaml}"
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
EXAMPLE="$APP_DIR/config.example.yaml"

# 1. Seed a default config into the writable volume if none was supplied. An existing config is never touched.
#    The example keeps bare-metal-safe defaults (uploads off, downloads off). Inside the container the server
#    listens on a network interface and so always enforces an access key, which is the condition those two settings
#    wait for: the seed turns uploads on and allows downloads under /data/datasets, so a fresh container can create a
#    list and download a copy. The two substitutions are anchored on the example's own lines; if an anchor ever
#    stops matching, the seed is left unchanged and the warning below says so.
if [ ! -f "$CONFIG" ]; then
    if [ -w "$(dirname "$CONFIG")" ]; then
        DOWNLOAD_ROOT="$(dirname "$CONFIG")/datasets"
        sed -e 's|^  upload_enabled: false.*$|  upload_enabled: true|' \
            -e "s|^  download_roots: \[\].*\$|  download_roots: [$DOWNLOAD_ROOT]|" \
            "$EXAMPLE" > "$CONFIG"
        mkdir -p "$DOWNLOAD_ROOT" 2>/dev/null || echo "entrypoint: could not create $DOWNLOAD_ROOT" >&2
        grep -q '^  upload_enabled: true$' "$CONFIG" && grep -q "^  download_roots: \[$DOWNLOAD_ROOT\]\$" "$CONFIG" \
            || echo "entrypoint: warning: the seeded config kept uploads or downloads off (example layout changed)" >&2
        echo "entrypoint: seeded default config -> $CONFIG (uploads on, downloads under $DOWNLOAD_ROOT)"
    else
        echo "entrypoint: $CONFIG absent and $(dirname "$CONFIG") not writable;" \
             "falling back to the built-in config.example.yaml (uploads and downloads stay off)" >&2
        CONFIG="$EXAMPLE"
    fi
fi
export LUC_ANALYTICS_CONFIG="$CONFIG"
# Relative paths in the config (results database, secret store, runtime overlay, caches) resolve against the working
# directory, so run from the config's folder: with the default /data/config.yaml every piece of state lands in the
# /data volume and survives the container.
[ -d "$(dirname "$CONFIG")" ] && cd "$(dirname "$CONFIG")"

# 2. Fail fast on a broken install before any large download.
luc-analytics doctor --config "$CONFIG"

# 3. Optional: hydrate datasets from a distribution manifest.
if [ -n "${LUC_ANALYTICS_DISTRIBUTION_MANIFEST:-}" ]; then
    echo "entrypoint: hydrating from $LUC_ANALYTICS_DISTRIBUTION_MANIFEST"
    luc-analytics hydrate --config "$CONFIG" --distribution "$LUC_ANALYTICS_DISTRIBUTION_MANIFEST"
fi

# 4. Verb dispatch. Inside a container the server must listen on 0.0.0.0 for a published port to reach
#    it, so `serve` requires an access key: LUC_ANALYTICS_ACCESS_KEY (env or Docker secret), or one that
#    `luc-analytics serve` generates under /data/state and prints once. Publish the port on the host's
#    loopback only (docker run -p 127.0.0.1:8000:8000 ...) unless other machines must reach it.
case "${1:-serve}" in
    serve)
        # Warn-only: a missing dataset credential must not stop the container before the Settings page, where the
        # credential is entered, is reachable. (The image health check calls GET /api/health, not this probe.)
        luc-analytics doctor --config "$CONFIG" --check-store \
            || echo "entrypoint: warning: the dataset-store check failed; serving anyway (see Settings)" >&2
        exec luc-analytics serve --host "${LUC_ANALYTICS_BIND_HOST:-0.0.0.0}" --port "${PORT:-8000}" --config "$CONFIG"
        ;;
    doctor)
        exec luc-analytics doctor --config "$CONFIG" --check-store
        ;;
    *)
        exec "$@"
        ;;
esac
