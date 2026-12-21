#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# Run the served-build e2e suite (real Chromium) against BASE_URL (default :8000).
#   tests/e2e/run.sh                      # all suites
#   BASE_URL=http://127.0.0.1:8000 tests/e2e/run.sh settings-persistence
#   E2E_SUITE_DIR=<dir> tests/e2e/run.sh  # run the *.e2e.mjs suites found in <dir> instead (the exit-code harness check)
#
# Exit code: the worst verdict across the suites, where 1 beats 2 beats 0.
#   0  every suite passed
#   1  at least one suite FAILED (exit 1, or any exit other than 0/2); a deploy chain should roll back
#   2  no suite failed and at least one was INCONCLUSIVE (exit 2: it could not reach a verdict, either because setup
#      failed or because a served-build condition, such as the capture-readiness gate refusing an export, kept an
#      observable from being exercised); a deploy chain should record the smoke as inconclusive by name and keep going
#   2  is also this script's own exit when node / Playwright are missing (the suites could not run at all).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
SUITE_DIR="${E2E_SUITE_DIR:-$HERE}"
export BASE_URL="${BASE_URL:-http://127.0.0.1:8000}"
command -v node >/dev/null 2>&1 || { echo "run.sh: node not found" >&2; exit 2; }
[ -d "$ROOT/web/node_modules/playwright" ] || { echo "run.sh: web/node_modules/playwright missing (npm ci in web/)" >&2; exit 2; }
# Bundler-dependency preflight.
# The two global-grid suites (`pdf-report-layout`, `presence-paint`) bundle the product's decoder
# (`web/src/lib/vizgridWire.ts`, through `tests/e2e/vizgridWire.mjs`) with the web toolchain's esbuild, and esbuild
# resolves the decoder's runtime dependency out of the tree's `web/node_modules`. (`map-ux` is not one of them:
# it imports only `fixture-list.mjs`, so the preflight is inert for it.) A tree whose install predates that
# dependency (a stale node_modules, for example one linked into a build worktree that never runs `npm ci`) cannot
# build the bundle, so those suites reach no verdict with `Could not resolve "fzstd"`. When the tree's own install
# does not carry it, this preflight installs it at the version `web/package.json` declares into a private directory
# from the npm cache (`npm install --offline`: never a network fetch; a cold cache fails by name below) and exports
# NODE_PATH, which the loader hands to esbuild. Nothing under the tree is written, so a linked node_modules is never
# touched. Nothing changes when the tree's install is complete.
E2E_BUNDLE_DEPS=""
if [ -d "$ROOT/web/node_modules" ] && [ ! -e "$ROOT/web/node_modules/fzstd" ]; then
  e2e_dep_spec="$(node -e 'const p=require(process.argv[1]);const d=(p&&p.dependencies)||{};process.stdout.write(d.fzstd?("fzstd@"+d.fzstd):"")' "$ROOT/web/package.json" 2>/dev/null || true)"
  if [ -n "$e2e_dep_spec" ]; then
    E2E_BUNDLE_DEPS="$(mktemp -d "${TMPDIR:-/tmp}/t1b-e2e-bundle-deps-XXXXXX")"
    if (cd "$E2E_BUNDLE_DEPS" && printf '{"name":"t1b-e2e-bundle-deps","private":true}\n' > package.json && npm install --offline --no-audit --no-fund --no-package-lock --prefix "$E2E_BUNDLE_DEPS" "$e2e_dep_spec" >/dev/null 2>&1); then
      export NODE_PATH="$E2E_BUNDLE_DEPS/node_modules${NODE_PATH:+:$NODE_PATH}"
      echo "run.sh: web/node_modules carries no fzstd; took $e2e_dep_spec from the npm cache (--offline) into $E2E_BUNDLE_DEPS for the bundle"
    else
      rm -rf "$E2E_BUNDLE_DEPS"; E2E_BUNDLE_DEPS=""
      echo "run.sh: web/node_modules carries no fzstd and the --offline install failed (cold npm cache?); the global-grid suites will report no verdict" >&2
    fi
  else
    echo "run.sh: web/node_modules carries no fzstd and web/package.json declares no fzstd version to take" >&2
  fi
fi
[ -n "$E2E_BUNDLE_DEPS" ] && trap 'rm -rf "$E2E_BUNDLE_DEPS"' EXIT
if [ "$#" -gt 0 ]; then
  suites=("$@")
else
  suites=()
  for f in "$SUITE_DIR"/*.e2e.mjs; do [ -e "$f" ] && suites+=("$(basename "$f" .e2e.mjs)"); done
fi
# An empty discovery is NO VERDICT, never "all passed": a mistyped or empty E2E_SUITE_DIR must not satisfy the
# smoke. Exit 2 (inconclusive) naming the directory.
[ "${#suites[@]}" -gt 0 ] || { echo "run.sh: no *.e2e.mjs suites found in $SUITE_DIR (nothing ran — inconclusive)" >&2; exit 2; }
rc=0
inconclusive=()
failed=()
for s in "${suites[@]}"; do
  echo "=== e2e ${s} against ${BASE_URL} ==="
  node "$SUITE_DIR/${s}.e2e.mjs"
  src=$?
  if [ "$src" -eq 0 ]; then
    continue
  elif [ "$src" -eq 2 ]; then
    inconclusive+=("$s")
    [ "$rc" -eq 0 ] && rc=2
  else
    failed+=("$s (rc=$src)")
    rc=1
  fi
done
[ "${#failed[@]}" -gt 0 ] && echo "run.sh: FAILED suites: ${failed[*]}" >&2
[ "${#inconclusive[@]}" -gt 0 ] && echo "run.sh: INCONCLUSIVE suites (no verdict): ${inconclusive[*]}" >&2
echo "run.sh: exit $rc ($([ "$rc" -eq 0 ] && echo all passed || ([ "$rc" -eq 2 ] && echo inconclusive, nothing failed || echo a suite failed)))"
exit "$rc"
