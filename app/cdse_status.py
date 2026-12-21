# SPDX-License-Identifier: Apache-2.0

"""One readiness statement about the Sentinel-2 (CDSE) basemap, for the doctor command.

The map layer and the Settings "Test connection" button are both gated on `maps.cdse_enabled`, and a config seeded
before the CDSE endpoint values existed turns the provider OFF. That is invisible until someone opens the map or
presses Test, where it used to read as "the provider is misconfigured on the server". The doctor says it once, at
startup, in the operator's own vocabulary — and never reads or prints the credential value, which lives in the
secret store only.

Original to LUC Analytics.
"""
from __future__ import annotations

from app.config import AppConfig


def disabled_warning(cfg: AppConfig) -> str | None:
    """One line naming the setting to change, or None when the provider is on."""
    if cfg.maps.cdse_enabled:
        return None
    return (
        "warning: the Sentinel-2 (CDSE) basemap is turned off in this server's configuration "
        "(maps.cdse_enabled: false). The Sentinel-2 map layer and its Settings credential test stay "
        "unavailable until it is set to true and the server restarts. An Instance ID from the Copernicus "
        "Data Space dashboard is the only credential it needs."
    )
