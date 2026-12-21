# SPDX-License-Identifier: Apache-2.0
"""One edition has one date on every screen: WRI's updatetime day when recorded, else the date in the edition's
name, else none. The rule is computed on the server and carried by plan rows, cards and Data used lines; the
version date rule (which may be the day a local copy was made) is a different meaning and stays unchanged.
"""
from __future__ import annotations

import json
from pathlib import Path

import duckdb
import pytest

from app.config import AppConfig, DatasetConfig, loss_years
from app.core import profiles, versions
from app.results import seed, vintage
from tests.core.test_dataset_version_history import env, s3  # noqa: F401 - fixtures

pytestmark = pytest.mark.register

OWNER_NOVEMBER = "s3://gnw-monitoring-data/zarrs/intdist.date_conf.v20261101.zarr"
OWNER_DECEMBER = "s3://gnw-monitoring-data/zarrs/intdist.date_conf.v20261206.zarr"


# ── T1: the one rule ─────────────────────────────────────────────────────────────────────────────────────────────
def test_t1_the_edition_date_rule_and_one_token_pattern():
    # updatetime wins over the name date; its day is the edition date
    assert vintage.edition_date_of("2026-11-04T16:16:49Z", OWNER_NOVEMBER) == "2026-11-04"
    # the name date when no updatetime was recorded
    assert vintage.edition_date_of(None, OWNER_DECEMBER) == "2026-12-06"
    # the LAST version token in a path names the store, not an older dated parent folder
    assert vintage.edition_date_of(None, "s3://b/v20260708/x.v20261004.zarr") == "2026-10-04"
    # no updatetime and no token -> no edition date
    assert vintage.edition_date_of(None, "/mnt/data/intdist_date_conf.zarr") is None
    # a copied_at alone never gives an edition date (the version date is copied_at; the edition date stays None)
    copied_only = {"source_identity": "id", "version_id": "v-copy", "source_kind": "local",
                   "uri": "/mnt/data/intdist_date_conf.zarr", "upstream_updatetime": None,
                   "version_copied_at": "2026-10-20T12:00:00Z"}
    recorded = vintage.recorded_version(json.dumps({"pixel_area": copied_only, "__vintage__": {}}), "pixel_area")
    assert (recorded["date"], recorded["date_kind"]) == ("2026-10-20T12:00:00Z", "copied")
    assert recorded["edition_date"] is None
    assert vintage.edition_date_of(None, None) is None

    # one token pattern only: the v<8 digits> regex lives in publisher_dates.py alone
    root = Path(__file__).resolve().parents[2]
    pattern = r"v(\d{8})"
    containing = sorted(
        p.relative_to(root).as_posix() for p in (root / "app").rglob("*.py")
        if pattern in p.read_text(encoding="utf-8")
    )
    assert containing == ["app/core/publisher_dates.py"]


# ── T2: the owner's two alerts editions ────────────────────────────────────────────────────────────────────────
def test_t2_the_owners_two_alerts_editions_give_2026_11_04_and_2026_12_06():
    assert vintage.edition_date_of("2026-11-04T16:16:49Z", OWNER_NOVEMBER) == "2026-11-04"
    assert vintage.edition_date_of(None, OWNER_DECEMBER) == "2026-12-06"


# ── T3: plan rows, cards and a recorded list's Data used agree with the rule ──────────────────────────────────
def test_t3_plan_cards_and_data_used_carry_the_same_edition_date(env):
    from tests.core.test_dataset_version_history import _read_manifest

    client, cfg = env["client"], env["cfg"]
    _read_manifest(client)

    plan = client.post("/api/settings/profiles/resolve", json={"name": profiles.LATEST}).json()
    plan_row = plan["datasets"]["pixel_area"]
    assert plan_row["edition_date"] == vintage.edition_date_of(plan_row["updatetime"], plan_row["location"])
    assert plan_row["edition_date"] == "2026-07-08"
    for row in plan["datasets"].values():
        assert row["edition_date"] == vintage.edition_date_of(row["updatetime"], row["location"])

    sources = client.get("/api/settings/sources").json()["sources"]
    card = next(item for item in sources if item["cfg_key"] == "pixel_area")
    assert card["edition_date"] == vintage.edition_date_of(card["selected_version"]["updatetime"], card["location"])
    assert card["edition_date"] == "2026-07-08"
    for item in sources:
        if item.get("configured") and item.get("location"):
            assert item.get("edition_date") == vintage.edition_date_of(
                (item.get("selected_version") or {}).get("updatetime"), item["location"]
            )

    db = cfg.output.duckdb_path
    seed.seed_synthetic(db, list_id="ed-001", n=1, years=loss_years(cfg.analysis), processed_date="2026-12-16")
    pixel_rec = {
        "source_identity": "id-pixel", "version_id": "ver-pixel", "source_kind": "s3",
        "uri": plan_row["location"], "upstream_location": plan_row["location"],
        "upstream_hash": "h-pixel", "upstream_updatetime": plan_row["updatetime"],
    }
    alerts_rec = {
        "source_identity": "id-alerts", "version_id": "ver-alerts", "source_kind": "s3",
        "uri": OWNER_DECEMBER, "upstream_location": OWNER_DECEMBER,
        "upstream_hash": "h-alerts", "upstream_updatetime": None,
    }
    recorded = {"pixel_area": pixel_rec, "int_dist": alerts_rec,
                "__vintage__": {"schema": 1, "recorded_at": "2026-12-16T00:00:00Z", "profile": None}}
    con = duckdb.connect(db)
    con.execute("UPDATE lists SET dataset_version = ? WHERE list_id = 'ed-001'", [json.dumps(recorded)])
    con.close()

    listed = next(x for x in client.get("/api/lists").json() if x["list_id"] == "ed-001")
    lines = {line["dataset"]: line for line in listed["data_used"]["datasets"]}
    assert lines["pixel_area"]["edition_date"] == vintage.edition_date_of(
        pixel_rec["upstream_updatetime"], pixel_rec["upstream_location"]
    )
    assert lines["int_dist"]["edition_date"] == vintage.edition_date_of(
        alerts_rec["upstream_updatetime"], alerts_rec["upstream_location"]
    )
    assert (lines["pixel_area"]["edition_date"], lines["int_dist"]["edition_date"]) == ("2026-07-08", "2026-12-06")


# ── T4: the version date rule and versions.public are unchanged ───────────────────────────────────────────────
def test_t4_version_date_and_public_keep_copied_at_and_the_copied_kind(tmp_path):
    copied_at = "2026-10-20T12:00:00Z"
    assert vintage.version_date_of(None, copied_at) == vintage.VersionDate(copied_at, "copied")
    cfg = AppConfig(datasets=DatasetConfig(
        root=str(tmp_path / "data"),
        uris={},
        source_store_path=str(tmp_path / "source_config.json"),
    ))
    row = {"version_id": "ver-copy", "cfg_key": "pixel_area", "origin": "downloaded", "state": "ready",
           "updatetime": None, "copied_at": copied_at, "local_path": None}
    public = versions.public(cfg, row)
    assert (public["version_date"], public["date_kind"]) == (copied_at, "copied")
