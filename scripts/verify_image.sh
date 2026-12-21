#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# verify_image.sh — build the thin image, assert the size ceiling, run the
# real-store healthcheck, then run one small first analysis against WRI online.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE_SIZE_CEILING_MB=3500
IMAGE_TAG="${IMAGE_TAG:-luc-analytics:verify}"
DOCKERFILE="${DOCKERFILE:-Dockerfile}"
CONTEXT="${CONTEXT:-.}"

fail() { echo "FAIL [$1] $2"; exit 1; }
ok()   { echo "OK   [$1] $2"; }

# 1. Build.
echo "== building $IMAGE_TAG =="
docker build -f "$DOCKERFILE" -t "$IMAGE_TAG" "$CONTEXT"
ok build "image built: $IMAGE_TAG"

# 2. Size ceiling.
size_bytes="$(docker image inspect "$IMAGE_TAG" --format '{{.Size}}')"
size_mb=$(( size_bytes / 1024 / 1024 ))
if [ "$size_mb" -gt "$IMAGE_SIZE_CEILING_MB" ]; then
    fail size "image ${size_mb}MB exceeds ceiling ${IMAGE_SIZE_CEILING_MB}MB"
fi
ok size "image ${size_mb}MB <= ceiling ${IMAGE_SIZE_CEILING_MB}MB"

# 3. Non-root user assertion.
uid="$(docker run --rm --entrypoint id "$IMAGE_TAG" -u)"
if [ "$uid" = "0" ]; then
    fail nonroot "image runs as root (uid 0)"
fi
ok nonroot "runs as non-root uid $uid"

# 4. Import preflight (no store mounted -> liveness pass, exit 0).
docker run --rm --entrypoint luc-analytics "$IMAGE_TAG" doctor \
    || fail doctor "luc-analytics doctor import preflight failed"
ok doctor "import preflight OK"

# 5. Real-store healthcheck on the unhydrated image (degrades cleanly).
docker run --rm --entrypoint luc-analytics "$IMAGE_TAG" doctor --check-store \
    || fail check-store "luc-analytics doctor --check-store failed on unhydrated image"
ok check-store "real-store healthcheck OK (liveness w/o data)"

# 6. First analysis on a fresh volume. WRI online bills the reader's AWS account, so this step
#    needs a key before it starts a container that could read the bucket.
echo "== first analysis (WRI online) =="
if [ -z "${AWS_ACCESS_KEY_ID:-}" ] && [ -z "${LUC_ANALYTICS_SOURCE_S3_KEY:-}" ]; then
    echo "FAIL [first-analysis] needs an AWS key (WRI online is billed to your AWS account): export AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, then run again"
    exit 1
fi

CONTAINER=""
VOLUME=""
cleanup() {
    if [ -n "$CONTAINER" ]; then
        docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
    fi
    if [ -n "$VOLUME" ]; then
        docker volume rm "$VOLUME" >/dev/null 2>&1 || true
    fi
}
trap cleanup EXIT

CONTAINER="luc-analytics-first-analysis-$$"
VOLUME="luc-analytics-first-analysis-$$"
HOST_PORT="${FIRST_ANALYSIS_PORT:-18081}"
ACCESS_KEY="${LUC_ANALYTICS_ACCESS_KEY:-}"
if [ -z "$ACCESS_KEY" ]; then
    ACCESS_KEY="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
fi
export LUC_ANALYTICS_ACCESS_KEY="$ACCESS_KEY"

docker_env=()
for name in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN LUC_ANALYTICS_SOURCE_S3_KEY LUC_ANALYTICS_ACCESS_KEY; do
    if [ -n "${!name:-}" ]; then
        docker_env+=(-e "$name")
    fi
done

docker run -d --name "$CONTAINER" \
    -p "127.0.0.1:${HOST_PORT}:8000" \
    -v "${VOLUME}:/data" \
    "${docker_env[@]}" \
    "$IMAGE_TAG" >/dev/null

base_url="http://127.0.0.1:${HOST_PORT}"
health_deadline=$((SECONDS + 120))
until curl -fsS --max-time 10 --connect-timeout 5 "${base_url}/api/health" >/dev/null 2>&1; do
    if [ "$SECONDS" -ge "$health_deadline" ]; then
        docker logs "$CONTAINER" >&2 || true
        fail first-analysis "health endpoint did not answer within 2 minutes"
    fi
    sleep 2
done

fixture="$ROOT/tests/fixtures/first-analysis-SYN.geojson"
# The access key goes to curl on stdin, never on its command line, so it stays out of the
# host process list.
if ! accepted="$(printf 'X-LUC-Access-Key: %s\n' "$ACCESS_KEY" | curl -fsS \
        --max-time 120 --connect-timeout 10 \
        -H @- \
        -F "file=@${fixture};type=application/geo+json" \
        "${base_url}/api/uploads")"; then
    fail first-analysis "upload request failed"
fi
job_id="$(printf '%s' "$accepted" | sed -n 's/.*"job_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
if [ -z "$job_id" ]; then
    fail first-analysis "upload response carried no job id"
fi

# The status body nests analysis_progress rows that carry their own "state", so read each
# field from the top-level object instead of matching the last occurrence in the raw text.
status_field() {
    local name="$1"
    printf '%s' "$status" | docker exec -i "$CONTAINER" python -c '
import json, sys
value = json.load(sys.stdin).get(sys.argv[1])
print("" if value is None else value)
' "$name"
}

deadline=$((SECONDS + 900))
last_state=""
finished=0
while [ "$SECONDS" -lt "$deadline" ]; do
    if ! status="$(printf 'X-LUC-Access-Key: %s\n' "$ACCESS_KEY" | curl -fsS \
            --max-time 30 --connect-timeout 10 \
            -H @- "${base_url}/api/uploads/${job_id}")"; then
        fail first-analysis "status request failed"
    fi
    state="$(status_field state)"
    last_state="$state"
    code="$(status_field code)"
    if [ "$state" = "error" ] || [ "$state" = "done" ] || [ "$state" = "registering" ]; then
        fail first-analysis "job ${job_id} ended in state '${state}' (code ${code:-unknown})"
    fi
    if [ "$state" = "awaiting_commit" ]; then
        locations_ok="$(status_field locations_ok)"
        locations_error="$(status_field locations_error)"
        if [ "$locations_ok" = "1" ] && [ "$locations_error" = "0" ]; then
            ok first-analysis "job ${job_id}: 1 location analyzed, 0 errors"
            finished=1
            break
        fi
        fail first-analysis "job ${job_id} reached awaiting_commit with ${locations_ok:-?} locations ok and ${locations_error:-?} errors (code ${code:-unknown})"
    fi
    sleep 5
done
if [ "$finished" -eq 0 ]; then
    fail first-analysis "job ${job_id} did not reach awaiting_commit with 1/0 within 15 minutes (last state: ${last_state:-none}, code: ${code:-unknown})"
fi

echo "ALL IMAGE CHECKS PASSED"
