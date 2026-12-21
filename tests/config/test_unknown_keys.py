# SPDX-License-Identifier: Apache-2.0
"""A misspelt config key is reported, and under `security` it stops the load."""
from __future__ import annotations

import logging
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.config import AppConfig, load_config
from app.config_unknown_keys import unknown_key_paths

EXAMPLE = Path(__file__).resolve().parents[2] / "config.example.yaml"


def _write(tmp_path: Path, extra_after: dict[str, str]) -> str:
    """The example with a line inserted after each anchor line (keys are two-space indented under their section)."""
    out = []
    for line in EXAMPLE.read_text().splitlines():
        out.append(line)
        for anchor, added in extra_after.items():
            if line.startswith(anchor):
                out.append(added)
    path = tmp_path / "config.yaml"
    path.write_text("\n".join(out) + "\n")
    return str(path)


def _unknown_warnings(caplog) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.name == "app.config_unknown_keys"]


def test_the_shipped_example_has_no_unknown_key(tmp_path, caplog):
    with caplog.at_level(logging.WARNING):
        load_config(_write(tmp_path, {}))
    assert _unknown_warnings(caplog) == []


@pytest.mark.parametrize(
    ("anchor", "line", "dotted"),
    [
        ("  upload_enabled:", "  upload_enabeld: true", "ingest.upload_enabeld"),
        ("    job_artifact_ttl_s:", "    job_artifact_tl_s: 1", "ingest.async_upload.job_artifact_tl_s"),
        ("    get_per_1000:", "    get_per_1001: 1", "datasets.cost_model.get_per_1001"),
    ],
)
def test_unknown_key_in_any_section_is_logged_with_its_dotted_path(tmp_path, caplog, anchor, line, dotted):
    with caplog.at_level(logging.WARNING):
        cfg = load_config(_write(tmp_path, {anchor: line}))
    assert isinstance(cfg, AppConfig)  # loading still succeeds: an unknown key is a warning outside `security`
    messages = _unknown_warnings(caplog)
    assert len(messages) == 1 and repr(dotted) in messages[0]


def test_unknown_top_level_key_is_logged(tmp_path, caplog):
    path = Path(_write(tmp_path, {}))
    path.write_text(path.read_text() + "\nlogging_level: DEBUG\n")
    with caplog.at_level(logging.WARNING):
        load_config(str(path))
    assert any("'logging_level'" in m for m in _unknown_warnings(caplog))


def test_unknown_key_under_security_fails_the_load(tmp_path):
    path = _write(tmp_path, {"  secret_key_file:": "  secret_kye_file: ./other.key"})
    with pytest.raises(ValidationError) as exc:
        load_config(path)
    assert "security.secret_kye_file" in str(exc.value)


def test_walker_reaches_into_dicts_and_lists_of_models():
    doc = {
        "datasets": {"uris": {}, "zarr_store": {"max_gbb": 1}},
        "ui": {"render_bands": [{"zoom_min": 0, "zoom_max": 1, "agg": 1, "cell_px": 4}], "nope": 1},
    }
    assert sorted(unknown_key_paths(AppConfig, doc)) == ["datasets.zarr_store.max_gbb", "ui.nope"]
