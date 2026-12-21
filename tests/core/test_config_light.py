# SPDX-License-Identifier: Apache-2.0
from pathlib import Path

import yaml

from app.config import MapsConfig


def test_light_defaults():
    m = MapsConfig()
    assert m.light_tiles_url_template is None and m.light_tiles_attribution is None
    assert m.light_subdomains == "abcd"
    assert m.basemap_provider_max_zoom["light"] == 20


def test_example_documents_light_fields():
    doc = yaml.safe_load(Path("config.example.yaml").read_text())["maps"]
    for k in ("light_tiles_url_template", "light_tiles_attribution", "light_subdomains"):
        assert k in doc
    assert doc["basemap_provider_max_zoom"]["light"] == 20
    assert "light_tiles_api_key" not in doc
