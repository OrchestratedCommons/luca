#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# Image hygiene check. Fails BY NAME when an image carries a secret (secret store, key files,
# .env, source_config.json, runtime overlay, a deployer's config.yaml, AWS/GitHub/PEM key material, a credential
# baked into ENV/labels/history). See scripts/image_hygiene.py for the rules.
#
#   scripts/image-hygiene.sh <image>        exit 0 PASS · 1 FAIL (findings listed) · 2 could not look (no verdict)
#   IMAGE_ENGINE=podman scripts/image-hygiene.sh <image>
#
# Run it on a built image tag before publishing the image.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$#" -ge 1 ] || { echo "usage: $0 <image> | --tar <file> | --dir <tree>" >&2; exit 2; }
exec python3 "$HERE/image_hygiene.py" "$@"
