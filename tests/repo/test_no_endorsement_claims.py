# SPDX-License-Identifier: Apache-2.0
"""What the backend serves claims no parity with, validation by or endorsement from any other product.

WRI's Terms of Use for GNW Self-Hosted Monitoring (paragraph J) forbid implying sponsorship, partnership,
certification or approval; the wording rule for this project is "using methods adapted from WRI's
published scripts". Every CSV export leads with the attribution block.
"""
from __future__ import annotations

import json
import pathlib
import re

import yaml

from app.config import AppConfig, DatasetConfig, DemoConfig
from app.core import viz_worker
from app.results import attribution

ROOT = pathlib.Path(__file__).resolve().parents[2]

# Claims the app must never make about its results (lower case).
CLAIMS = ("parity", "validated", "reproduces", "matches gfw", "endorsed by", "certified", "preview", "not yet")


def _claims(text: str) -> list[str]:
    low = text.lower()
    return [c for c in CLAIMS if c in low]


def test_detector_fires_on_a_claim():
    assert _claims("Post-2020 loss figures parity-validated") == ["parity", "validated"]


def test_health_message_makes_no_claim(client):
    message = client.get("/api/health").json()["message"]
    assert _claims(message) == [], message
    assert "adapted from WRI's published scripts" in message


def test_default_and_example_config_agree():
    default = DemoConfig().banner_message
    example = yaml.safe_load((ROOT / "config.example.yaml").read_text(encoding="utf-8"))["demo"]["banner_message"]
    assert example == default


def test_openapi_title_is_the_product_name(client):
    assert client.get("/openapi.json").json()["info"]["title"] == "LUC Analytics"


def test_csv_exports_carry_attribution_and_no_claim(client):
    urls = (
        "/api/lists/demo-001/export?analysis=post2020",
        "/api/lists/demo-001/export?analysis=alerts",
    )
    for url in urls:
        res = client.get(url)
        assert res.status_code == 200, (url, res.status_code, res.text[:200])
        assert res.headers["content-type"].startswith("text/csv")
        text = res.content.decode("utf-8-sig")
        block = attribution.comment_lines(text)
        # the demo list is synthetic, so its block says so instead of citing WRI data
        assert block == [attribution.SYNTHETIC_NOTE, attribution.METHOD_NOTE], url
        assert _claims("\n".join(block)) == [], url
        assert attribution.strip_csv_block(text).strip(), url


def _markdown_text(text: str) -> str:
    """Drop blockquote prefixes and bold markers so the source wording can be compared."""
    lines = []
    for line in text.splitlines():
        if line.startswith("> "):
            line = line[2:]
        elif line == ">":
            line = ""
        lines.append(line.replace("**", ""))
    return "\n".join(lines)


def _html_text(text: str) -> str:
    return re.sub(r"<[^>]+>", "", text)


def test_wri_note_reaches_every_language_and_place():
    for lang in ("en", "es", "fr", "id", "pt"):
        note = json.loads(
            (ROOT / "web" / "src" / "locales" / lang / "help.json").read_text(encoding="utf-8")
        )["about"]["wriNote"]
        guide = ROOT / "docs" / "user-guide" / ("" if lang == "en" else lang)
        welcome = json.loads(
            (ROOT / "app" / "locales" / f"{lang}.json").read_text(encoding="utf-8")
        )["access"]["welcomeBody"]
        places = {
            "README.md": _markdown_text((ROOT / "README.md").read_text(encoding="utf-8")),
            f"{guide.relative_to(ROOT)}/README.md": _markdown_text(
                (guide / "README.md").read_text(encoding="utf-8")
            ),
            f"{guide.relative_to(ROOT)}/01-install-and-start.md": _markdown_text(
                (guide / "01-install-and-start.md").read_text(encoding="utf-8")
            ),
            f"app/locales/{lang}.json access.welcomeBody": _html_text(welcome),
        }
        for place, text in places.items():
            assert note in text, f"{place} is missing the {lang} WRI note"


def test_parity_state_flag_is_production_and_alerts_are_required(client):
    assert client.get("/api/health").json()["parity_state"] == "production"
    assert DemoConfig().parity_state == "production"
    keys = viz_worker.expected_ds_keys(AppConfig(datasets=DatasetConfig(uris={})))
    assert "int_dist_zarr" in keys
    assert "tcl_zarr" in keys
