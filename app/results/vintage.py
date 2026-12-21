# SPDX-License-Identifier: Apache-2.0

"""The "Data used" statement of a run: the one source every surface renders.

The PDF "Data used" block, the CSV sidecar and the results page header all read `data_used()`, so they can never
disagree. Input: the run's `dataset_versions` JSON as stored in `lists.dataset_version` (the write side is
app/core/vintage.py). A run recorded before vintage markers existed carries none and reads "vintage not recorded": never a
guessed date. Lives in app.results (no app.core import) so the lists/detail routers may read it.
"""

from __future__ import annotations

import csv
import io
import json
from typing import NamedTuple

from app import i18n
from app.results import csv_format
from app.results.csv_format import CsvDialect

VINTAGE_KEY = "__vintage__"
VINTAGE_SCHEMA = 1
LATEST_PROFILE = "__latest__"          # the built-in profile's machine name
LATEST_PROFILE_LABEL = i18n.t("en", "dataUsed.latestProfile")

# `recorded_version`'s three states
RECORDED = "recorded"
UNRECORDED = "unrecorded"
NOT_CAPTURED = "not_captured"


class VersionDate(NamedTuple):
    """The date of a version and the kind of record it came from: compares equal to `(None, None)` and carries
    `.date` / `.date_kind`."""

    date: str | None
    date_kind: str | None


def version_date_of(updatetime, copied_at) -> VersionDate:
    """The one date rule of a version: `updatetime` gives kind `manifest_updatetime`, else `copied_at` gives kind
    `copied`, else none. Never `created_at` (the day a registry row happened to be created is not a version date). A
    field counts when it is a non-empty value, and `date` is the value AS STORED, not cut to a day."""
    if updatetime:
        return VersionDate(updatetime, "manifest_updatetime")
    if copied_at:
        return VersionDate(copied_at, "copied")
    return VersionDate(None, None)


def edition_date_of(updatetime, location) -> str | None:
    """The one date rule of an edition: the day of WRI's `updatetime` when non-empty, else the date in the
    edition's name (`v20261206` -> `2026-12-06`), else none. The name token and its date come from the one shared
    rule in `app.core.publisher_dates`; a copy date is not an edition date."""
    if updatetime:
        return str(updatetime)[:10]
    from app.core import publisher_dates

    token = publisher_dates.version_token(location)
    return publisher_dates.token_date(token).isoformat() if token else None


def _parse(dataset_version) -> dict | None:
    if isinstance(dataset_version, dict):
        return dataset_version
    if not isinstance(dataset_version, str) or not dataset_version.strip().startswith("{"):
        return None
    try:
        value = json.loads(dataset_version)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def parse_versions(dataset_version) -> dict | None:
    """The run's recorded `dataset_versions` as a dict (None when absent or not JSON) — the S3 cost view reads it to compare
    what a run recorded with what each dataset reads now."""
    return _parse(dataset_version)


def recorded_version(dataset_version, cfg_key: str) -> dict:
    """THE one reader of what a List recorded for ONE dataset (`lists.dataset_version`).

    Input is the raw stored value OR an already-parsed dict (the one parser, `_parse`). `state` is `recorded` |
    `unrecorded` | `not_captured`: no parsable record gives `unrecorded`; a record with no dict entry for the dataset
    gives `not_captured`; an entry whose `source_identity` is not a non-empty string gives `unrecorded`; else
    `recorded`. Whenever the entry IS a dict the answer also carries its `version_id`, `content_id` (`upstream_hash`
    else `local_fingerprint`), `identity`, `date` / `date_kind` (the one rule, over `upstream_updatetime` and
    `version_copied_at`), `source_kind`, `uri`, `upstream_location` and whether the record carries the vintage
    marker — a pre-identity entry keeps those fields, because `rerun.compare` still compares its kind and location.
    """
    answer: dict = {
        "state": UNRECORDED,
        "cfg_key": cfg_key,
        "version_id": None,
        "content_id": None,
        "identity": None,
        "date": None,
        "date_kind": None,
        "edition_date": None,
        "source_kind": None,
        "uri": None,
        "upstream_location": None,
        "vintage_recorded": False,
    }
    parsed = _parse(dataset_version)
    if parsed is None:
        return answer
    answer["vintage_recorded"] = isinstance(parsed.get(VINTAGE_KEY), dict)
    rec = parsed.get(cfg_key)
    if not isinstance(rec, dict):
        answer["state"] = NOT_CAPTURED
        return answer
    identity = rec.get("source_identity")
    date, date_kind = version_date_of(rec.get("upstream_updatetime"), rec.get("version_copied_at"))
    location = rec.get("upstream_location") or rec.get("uri")
    answer.update({
        "version_id": rec.get("version_id"),
        "content_id": rec.get("upstream_hash") or rec.get("local_fingerprint"),
        "identity": identity,
        "date": date,
        "date_kind": date_kind,
        "edition_date": edition_date_of(rec.get("upstream_updatetime"), location),
        "source_kind": rec.get("source_kind"),
        "uri": rec.get("uri"),
        "upstream_location": rec.get("upstream_location"),
    })
    answer["state"] = RECORDED if isinstance(identity, str) and identity else UNRECORDED
    return answer


def profile_label(profile: dict | None, lang: str = "en", *, list_check: dict | None = None) -> str | None:
    """Label of the recorded profile for the server-rendered CSV, in `lang` (English by default); the UI localizes the
    built-in name itself. A user-named profile keeps its name. The built-in Latest is called Latest only when the
    run read WRI's list successfully; otherwise it reads as the saved-list label. A modified Latest keeps its
    modified wording."""
    if not profile or not profile.get("name"):
        return None
    name = i18n.t(lang, "dataUsed.latestProfile") if profile["name"] == LATEST_PROFILE else str(profile["name"])
    if profile.get("state") == "modified":
        return i18n.t(lang, "dataUsed.modified", name=name)
    if (profile["name"] == LATEST_PROFILE and profile.get("state") == "applied"
            and not (isinstance(list_check, dict) and list_check.get("ok") is True)):
        return i18n.t(lang, "dataUsed.latestNotRead", name=name)
    return name


def data_used(dataset_version, *, legacy: bool = False) -> dict:
    """What a run read, one line per source dataset (in recorded order). `recorded` False = the run predates vintage
    recording.

    `legacy` includes the per-dataset lines of a record written BEFORE the vintage marker existed. That record still
    names every dataset it read — its version id, date, source kind, location and hash — and the CSV export needs
    those facts: since the per-row dataset-version cell became a stamp that keys into the sidecar,
    the sidecar is the only place they can live, and dropping them would lose information the run did record.
    The API/UI/PDF "Data used" block asks for the default (False) and keeps its own answer for such a run: "vintage
    not recorded" is a statement about the vintage, not about whether any dataset was read.
    """
    parsed = _parse(dataset_version)
    marker = parsed.get(VINTAGE_KEY) if parsed else None
    if not isinstance(marker, dict):
        marker = None
    if marker is None and not legacy:
        return {"recorded": False, "recorded_at": None, "profile": None, "datasets": []}
    profile = marker.get("profile") if marker and isinstance(marker.get("profile"), dict) else None
    lines = []
    for cfg_key, rec in (parsed or {}).items():
        if cfg_key.startswith("__") or not isinstance(rec, dict):
            continue
        # The dataset's recorded facts come from the one reader; `currency_state` / `profile_name` are this
        # statement's own line extras, and the location order here stays `upstream_location` before `uri`.
        recorded = recorded_version(parsed, cfg_key)
        kind = recorded["source_kind"]
        lines.append({
            "dataset": cfg_key,
            "version_id": recorded["version_id"],
            "date": recorded["date"],
            "date_kind": recorded["date_kind"],
            "edition_date": recorded["edition_date"],
            "source_kind": kind,
            "where": kind if kind in ("local", "s3") else None,
            "location": recorded["upstream_location"] or recorded["uri"],
            "hash": recorded["content_id"],
            "currency_state": rec.get("currency_state"),
            "profile_name": rec.get("profile_name"),
        })
    return {"recorded": marker is not None, "recorded_at": (marker or {}).get("recorded_at"), "profile": profile,
            "datasets": lines, **({"list_check": marker["list_check"]}
                                if isinstance(marker, dict) and isinstance(marker.get("list_check"), dict) else {})}


def ef_data_used(dataset_version, *, legacy: bool = False) -> dict:
    """THE EF "data used": `data_used` limited to the datasets the EF pass alone reads (`datasets.ef_only_keys`), so
    the year-2020-baseline datasets (sbtn, jrc) are never named. The EF PDF block, the EF list sidecar and the EF CSV
    stamp all read this one filter."""
    from app.core import datasets  # lazy: keeps this module's import closure small (as queries_lists/window do)

    du = data_used(dataset_version, legacy=legacy)
    keep = datasets.ef_only_keys()
    return {**du, "datasets": [d for d in du["datasets"] if d["dataset"] in keep]}


SIDECAR_HEADER = ["dataset", "version_id", "date", "date_kind", "local_or_s3", "profile", "currency_at_run", "hash",
                  "location"]


def sidecar_csv(du: dict, lang: str = "en", dialect: CsvDialect = csv_format.DEFAULT) -> bytes:
    """The CSV sidecar ("<export>.data-used.csv"): the same lines as the PDF block, one row per source dataset.

    The header and the machine values (dataset keys, version ids, date kinds, local/s3, currency codes, hashes,
    locations) stay as is; the placeholder words (not recorded, none, the built-in profile name) are in `lang`.
    The dialect follows the export it accompanies (same separator and byte-order mark), so a reader that parsed one
    file can parse the other the same way.

    The rows are written whenever the run recorded per-dataset lines — including a record made BEFORE the vintage
    marker existed, whose detail would otherwise be lost (the per-row version cell is a stamp that keys into this
    file, not a copy of it). The single "vintage not recorded" row is written only when there is no per-dataset line
    at all: a run with no record, or the synthetic demo list."""
    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=dialect.delimiter, lineterminator="\r\n")
    writer.writerow(SIDECAR_HEADER)
    if not du.get("datasets"):
        writer.writerow([i18n.t(lang, "dataUsed.allDatasets"), "", i18n.t(lang, "dataUsed.notRecorded"),
                         "", "", "", "", "", ""])
    else:
        label = profile_label(du.get("profile"), lang, list_check=du.get("list_check")) or i18n.t(lang, "dataUsed.noProfile")
        date_not_recorded = i18n.t(lang, "dataUsed.dateNotRecorded")
        for d in du["datasets"]:
            writer.writerow([d["dataset"], d.get("version_id") or "", d.get("date") or date_not_recorded,
                             d.get("date_kind") or "", d.get("where") or "", label, d.get("currency_state") or "unknown",
                             d.get("hash") or "", d.get("location") or ""])
    return (csv_format.BOM + buf.getvalue()).encode("utf-8")
