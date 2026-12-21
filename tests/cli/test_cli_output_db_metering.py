# SPDX-License-Identifier: Apache-2.0
"""The CLI run's `cli_process` S3 rows go to the --output DB, never to cfg.output.duckdb_path."""
from __future__ import annotations

import os
from unittest.mock import patch

import duckdb
from click.testing import CliRunner

from app.cli import cli
from app.core import s3meter
from app.core.models import AlertsResult, Post2020Result


def test_cli_process_rows_land_in_the_output_db_only(tmp_path, monkeypatch):
    from app.config import load_config
    cfg = load_config("config.yaml")
    default_db = str(tmp_path / "default.duckdb")
    cfg.output.duckdb_path = default_db
    csv_dir = tmp_path / "csv_out"
    cfg.output.csv_dir = str(csv_dir)
    monkeypatch.setattr("app.cli.load_config", lambda *_a, **_k: cfg)
    src = tmp_path / "locs.geojson"
    src.write_text("{}")
    out = str(tmp_path / "out.duckdb")

    class F:
        location_id = 1
        name = "L"
        geometry = None

    def fake_open(_cfg):
        s3meter.active().add("pixel_area", "GET", 1000)
        return {}

    p = Post2020Result(location_id=1, name="L", status="ok", total_area_ha=1.0)
    a = AlertsResult(location_id=1, name="L", status="ok", total_area_ha=1.0)
    with patch("app.cli.read_features", return_value=[F()]), patch("app.cli.open_datasets", side_effect=fake_open), \
         patch("app.cli.read_dataset_meta", return_value={"derived_floor": None, "derived_stamp": None}), \
         patch("app.cli.resolve_alerts_window", return_value={"start_date": "2026-02-01", "start_mode": "auto", "end_date": "2026-05-31", "end_mode": "auto"}), \
         patch("app.cli.process_features", return_value=([p], [a], [])), \
         patch("app.cli.dataset_versions", return_value={}), \
         patch("app.cli.export_csv", return_value={"post2020": "p.csv", "alerts": "a.csv"}) as exporter:
        result = CliRunner().invoke(cli, ["run", str(src), "--output", out, "--list-id", "L1"])
    assert result.exit_code == 0, result.output
    exporter.assert_called_once()                 # the patched exporter ran, not the real one
    assert not csv_dir.exists()                   # and nothing was written into the configured csv_dir
    con = duckdb.connect(out, read_only=True)
    try:
        assert con.execute("SELECT count(*) FROM s3_metering WHERE phase = 'cli_process'").fetchone()[0] >= 1
    finally:
        con.close()
    assert not os.path.exists(default_db)
