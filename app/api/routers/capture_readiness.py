# SPDX-License-Identifier: Apache-2.0

"""The runtime readiness budget for captures, served by the backend. It is not a public asset and not
`import.meta.env` (which Vite inlines at build time), so it changes by editing this file and restarting the
server, with no rebuild. The client primes the fetch at drawer mount and re-reads the value at click time.
"""

from fastapi import APIRouter

router = APIRouter()

# Units: milliseconds. The frontend default (web/src/lib/captureReadinessConfig.ts) is the
# same 10_000; bounds there are 1 and 120_000 (values outside those bounds are a
# client-side configuration error and fail loudly).
CAPTURE_READINESS_BUDGET_MS = 10_000


@router.get("/api/capture-readiness-config.json")
def capture_readiness_config() -> dict:
    return {"budgetMs": CAPTURE_READINESS_BUDGET_MS}
