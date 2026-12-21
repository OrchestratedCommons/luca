#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Run the Python test suite in a clean Linux container, as a CI runner sees it: no PowerShell, no Windows drive, an
# empty HOME, no host credentials and no host files besides a copy of the committed tree. Run this locally before
# releasing; a test that passes only on the developer's machine fails here.
#
# Usage: scripts/clean-container-tests.sh [REF] [pytest args...]   (REF defaults to HEAD; pytest args default to
# the CI step's: tests --ignore=tests/smoke)
# Output: the pytest summary, then the sorted FAILED test ids, also written to $OUT_DIR/failed.txt (default
# $TMPDIR/clean-container-out, outside the tree). Exit status: pytest's.
#
# Two selections are deselected, both because they need the built web bundle, which needs Node and
# web/node_modules; this container has neither. The CI test job builds web/dist first and runs them there.
#   tests/api/test_maps.py::test_no_key_literal_in_source_or_built_bundle_real_build builds the web bundle.
#   tests/api/test_spa_fallback.py (whole file) serves web/dist/index.html and its assets.
# The run prints how many tests were deselected, so the reduced count is visible.
set -euo pipefail

REF="${1:-HEAD}"
shift || true
IMAGE="${IMAGE:-python:3.12}"
OUT_DIR="${OUT_DIR:-${TMPDIR:-/tmp}/clean-container-out}"
DESELECT="tests/api/test_maps.py::test_no_key_literal_in_source_or_built_bundle_real_build tests/api/test_spa_fallback.py"
WHY="need a built web/dist; this container has no Node; CI builds web/dist first and runs them there"

fail() { echo "FAIL [$1] $2"; exit 2; }
command -v docker >/dev/null 2>&1 || fail "docker" "docker not on PATH"
command -v git >/dev/null 2>&1 || fail "git" "git not on PATH"
git rev-parse --verify --quiet "$REF^{commit}" >/dev/null || fail "ref" "not a commit: $REF"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/src" "$OUT_DIR"
rm -f "$OUT_DIR/failed.txt" "$OUT_DIR/pytest.log"
: > "$OUT_DIR/failed.txt"
git archive "$REF" | tar -x -C "$work/src"

cat > "$work/run.sh" <<'EOF'
set -uo pipefail
cp -r /src /work && cd /work
python -m pip install -q --disable-pip-version-check -r requirements-test.lock >/dev/null || exit 3
python -m pip install -q --disable-pip-version-check --no-deps -e ".[test]" >/dev/null || exit 3
echo "== host: HOME=$HOME; /mnt/c present: $([ -e /mnt/c ] && echo yes || echo no)"
deselect_args=()
for d in $DESELECT; do deselect_args+=(--deselect "$d"); done
python -m pytest -q -p no:cacheprovider -rf "${deselect_args[@]}" "$@" > /out/pytest.log 2>&1
rc=$?
tail -1 /out/pytest.log
grep -E '^FAILED ' /out/pytest.log | sed -e 's/^FAILED //' -e 's/ - .*//' | sort -u > /out/failed.txt
chown -R "$HOST_IDS" /out
exit $rc
EOF

[ "$#" -gt 0 ] || set -- tests --ignore=tests/smoke  # the CI pytest step's selection
echo "== clean container: $IMAGE, tree $(git rev-parse --short "$REF"), deselected: $DESELECT ($WHY)"
set +e
docker run --rm -e HOME=/tmp/emptyhome -e DESELECT="$DESELECT" -e HOST_IDS="$(id -u):$(id -g)" \
  -v "$work/src:/src:ro" -v "$work/run.sh:/run.sh:ro" -v "$(cd "$OUT_DIR" && pwd):/out" \
  "$IMAGE" bash /run.sh "$@"
rc=$?
set -e
ndesel="$(tail -1 "$OUT_DIR/pytest.log" 2>/dev/null | grep -oE '[0-9]+ deselected' | grep -oE '[0-9]+' || true)"
echo "== deselected: ${ndesel:-0} tests ($WHY): $DESELECT"
echo "== failed ($(wc -l < "$OUT_DIR/failed.txt")):"
cat "$OUT_DIR/failed.txt"
exit $rc
