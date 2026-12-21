# SPDX-License-Identifier: Apache-2.0

"""Run vintage, the write side: what each analysis run read.

Every analysis run records, per dataset, what it read (version id, manifest updatetime, hash, source kind, currency
state at run time, profile name) plus the dataset profile in force, as ADDITIVE keys of the run's existing
`dataset_versions` JSON (`runs.dataset_versions` -> `lists.dataset_version`): no column or table changes, and an older
build reads the JSON exactly as before. The read side (the one "Data used" oracle) is app/results/vintage.py.
"""

from __future__ import annotations

from datetime import datetime, timezone

from app.config import AppConfig
from app.results.vintage import VINTAGE_KEY, VINTAGE_SCHEMA

__all__ = ["VINTAGE_KEY", "record", "dataset_fields"]


def record(cfg: AppConfig, *, list_check: dict | None = None) -> dict:
    """The run-level vintage marker (profile in force, the run-only switch, when it was captured). `list_check` is
    present only on a run that read WRI's list; an older run or one that read nothing keeps today's marker exactly."""
    from app.core import profiles, sourceconfig

    marker = {"schema": VINTAGE_SCHEMA, "recorded_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
              "profile": profiles.run_profile(cfg),
              "switch_to_latest": sourceconfig.run_switch_to_latest(cfg)}
    if list_check is not None:
        marker["list_check"] = list_check
    return marker


def dataset_fields(cfg: AppConfig, cfg_key: str, source, selected: dict | None, snapshot: dict | None,
                   profile_name: str | None) -> dict:
    """Additive per-dataset keys: the currency the card showed at run time (the same oracle), the profile name.

    One run-record refinement: while the copy's fingerprint is still being computed the card says the check could not
    look (`check_failed` / `scan_pending`); the RUN records `scan_pending` by its own name, because the run did read a
    real version id and date and only the comparison was outstanding. A run never waits for the scan."""
    from app.core import sourceconfig, versions

    try:
        decided = versions.currency_for(cfg, cfg_key, source, selected, snapshot)
    except Exception:  # noqa: BLE001 - an unreadable currency is recorded as unknown, never guessed
        decided = None
    state = (decided or {}).get("state")
    if (selected or {}).get("state") == "scanning":
        # The run did read a real version id and date; only the fingerprint comparison was still outstanding.
        state = "scan_pending"
    chosen_by_switch = cfg_key in sourceconfig.run_source_overrides(cfg)
    return {"currency_state": state, "profile_name": None if chosen_by_switch else profile_name}
