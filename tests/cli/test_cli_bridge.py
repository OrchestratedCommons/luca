# SPDX-License-Identifier: Apache-2.0
import os
import tempfile
from unittest.mock import patch
from click.testing import CliRunner
import duckdb
from app.cli import cli
from app.core.models import Post2020Result, AlertsResult
from app.results import queries


def test_cli_run_bridge():
    runner = CliRunner()
    
    with tempfile.TemporaryDirectory() as tmpdir:
        input_file = os.path.join(tmpdir, "my_locations.geojson")
        with open(input_file, "w") as f:
            f.write("{}")
            
        display_db = os.path.join(tmpdir, "display.duckdb")
        run_db = f"{display_db}.run.duckdb"
        
        class FakeFeature:
            location_id = 42
            name = "Test Loc"
            geometry = None
            
        fake_features = [FakeFeature()]
        
        fake_p_row = Post2020Result(
            location_id=42, name="Test Loc", status="ok", total_area_ha=100.0,
            sbtn_area_ha=80.0, jrc_area_ha=90.0, sbtn_loss_ha=15.0, jrc_loss_ha=18.0
        )
        fake_a_row = AlertsResult(
            location_id=42, name="Test Loc", status="ok", total_area_ha=100.0,
            alert_area_ha=12.5, sbtn_alert_area_ha=8.0, jrc_alert_area_ha=9.0
        )
        
        with patch("app.cli.read_features", return_value=fake_features), \
             patch("app.cli.open_datasets", return_value={}), \
             patch("app.cli.process_features", return_value=([fake_p_row], [fake_a_row], [])), \
             patch("app.cli.dataset_versions", return_value={}), \
             patch("app.results.export.export_csv", return_value={"post2020": "p.csv", "alerts": "a.csv"}):
                 
            result = runner.invoke(cli, [
                "run", input_file,
                "--output", display_db,
                "--list-id", "custom-id",
                "--list-name", "Custom Name"
            ])
            
            assert result.exit_code == 0, f"CLI execution failed: {result.output}"
            
            # Assert side file is deleted
            assert not os.path.exists(run_db), "Side file run.duckdb was not removed!"
            
            # Assert display DB exists and is queryable
            assert os.path.exists(display_db), "Display DB was not created!"
            
            conn = duckdb.connect(display_db)
            lists = queries.get_lists(conn)
            assert len(lists) == 1
            assert lists[0]["list_id"] == "custom-id"
            assert lists[0]["name"] == "Custom Name"
            
            post2020_res = queries.get_post2020_results(conn, "custom-id")
            assert len(post2020_res["rows"]) == 1
            assert post2020_res["rows"][0]["location_id"] == 42
            assert post2020_res["rows"][0]["total_area_ha"] == 100.0
            
            alerts_res = queries.get_alerts_results(conn, "custom-id")
            assert len(alerts_res["rows"]) == 1
            assert alerts_res["rows"][0]["location_id"] == 42
            assert alerts_res["rows"][0]["alert_area_ha"] == 12.5
            
            conn.close()
