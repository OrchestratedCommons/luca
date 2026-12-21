#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Build the thin image and run the in-image distribution hydrate smoke to a REAL PASS.
# Run this locally before releasing; the CI docker-smoke job is informational with a timeout.
set -euo pipefail

IMAGE_TAG="${IMAGE_TAG:-${1:-luc-analytics:smoke}}"
DOCKERFILE="${DOCKERFILE:-Dockerfile}"
CONTEXT="${CONTEXT:-.}"

fail() { echo "FAIL [$1] $2"; exit 1; }
ok()   { echo "OK   [$1] $2"; }

command -v docker >/dev/null 2>&1 || fail "docker" "docker not on PATH"

echo ">> building thin image ${IMAGE_TAG}"
docker build -f "${DOCKERFILE}" -t "${IMAGE_TAG}" "${CONTEXT}" || fail "build" "image build failed"
ok "build" "${IMAGE_TAG}"

echo ">> running in-image hydrate smoke (asserts a real hydrate, never a skip)"
LUC_ANALYTICS_SMOKE_IMAGE="${IMAGE_TAG}" python -m pytest \
    tests/smoke/test_distribution_smoke.py -v -m smoke -p no:cacheprovider \
    || fail "smoke" "in-image hydrate smoke did not pass"
ok "smoke" "in-image hydrate + negative-controls passed"

echo "SMOKE HYDRATE LANE: REAL PASS"
