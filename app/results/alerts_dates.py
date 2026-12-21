# SPDX-License-Identifier: Apache-2.0
# Adapted from post2020.py in World Resources Institute's GNW Self-Hosted
# Monitoring scripts (https://github.com/wri/gnw-self-hosted-monitoring),
# licensed under Apache-2.0. Modified for LUC Analytics; see NOTICE.
# Alignment with the upstream script: app/core/wri_alignment.py

"""Conversions between calendar dates and alerts day numbers (days since ALERTS_EPOCH)."""

from __future__ import annotations

from datetime import date, timedelta

ALERTS_EPOCH = date(2014, 12, 31)


def alert_day_number_from_date(value: date) -> int:
    """Convert a calendar date to an alerts day_number (days since ALERTS_EPOCH)."""
    return (value - ALERTS_EPOCH).days


def alert_day_number_from_iso(iso_date: str) -> int:
    """Convert an ISO date string (YYYY-MM-DD) to alerts day_number."""
    return alert_day_number_from_date(date.fromisoformat(iso_date))


def iso_from_alert_day_number(day_number: int) -> str:
    """Convert an alerts day_number back to ISO date string (YYYY-MM-DD)."""
    return (ALERTS_EPOCH + timedelta(days=int(day_number))).isoformat()
