#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# Arm the local pre-push secret scan in this clone (core.hooksPath is not cloned, so run this once per clone).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
git config core.hooksPath .githooks
chmod +x .githooks/pre-push scripts/secret-scan.sh 2>/dev/null || true
echo "[setup-hooks] core.hooksPath=.githooks armed in $(pwd); pre-push secret scan active."
