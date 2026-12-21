# SPDX-License-Identifier: Apache-2.0
"""config.example.yaml documents every setting and says when each one takes effect."""
from __future__ import annotations

import re
import types
import typing
from pathlib import Path

import yaml
from pydantic import BaseModel

from app.config import AppConfig

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "config.example.yaml"


def _model_of(annotation: object):
    origin = typing.get_origin(annotation)
    if origin is typing.Annotated:
        return _model_of(typing.get_args(annotation)[0])
    if origin in (typing.Union, types.UnionType):
        members = [a for a in typing.get_args(annotation) if a is not type(None)]
        return _model_of(members[0]) if len(members) == 1 else None
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return annotation
    return None


def _missing(model: type[BaseModel], document: object, prefix: str = "") -> list[str]:
    missing: list[str] = []
    for name, field in model.model_fields.items():
        if field.exclude:  # derived at load, never configured
            continue
        if not isinstance(document, dict) or name not in document:
            missing.append(prefix + name)
            continue
        sub = _model_of(field.annotation)
        if sub is not None:
            missing += _missing(sub, document[name], f"{prefix}{name}.")
    return missing


def test_every_model_field_appears_in_the_example():
    document = yaml.safe_load(EXAMPLE.read_text())
    assert _missing(AppConfig, document) == []


def test_missing_field_walker_negative_control():
    document = yaml.safe_load(EXAMPLE.read_text())
    del document["ingest"]["aoi_quad_segs"]
    del document["logging"]
    assert sorted(_missing(AppConfig, document)) == ["ingest.aoi_quad_segs", "logging"]


def test_every_top_level_section_says_when_a_change_takes_effect():
    lines = EXAMPLE.read_text().splitlines()
    sections = [i for i, ln in enumerate(lines) if re.match(r"^[a-z_]+:", ln)]
    assert sections
    for i in sections:
        nxt = next((j for j in sections if j > i), len(lines))
        head = "\n".join(lines[i : min(nxt, i + 6)])
        assert re.search(r"\[(restart|live)\]", head), f"section {lines[i]!r} has no [restart]/[live] marker"


def test_live_keys_are_exactly_the_runtime_overlay_keys():
    text = EXAMPLE.read_text()
    marked = re.findall(r"^\s*([a-z_]+):[^\n]*\[live\]", text, re.M)
    assert sorted(marked) == ["grid_store_max_gb", "max_cells_ceiling", "max_gb", "memory_budget_gb"]


def test_logging_level_is_documented_as_restart_bound():
    document = yaml.safe_load(EXAMPLE.read_text())
    assert document["logging"]["level"] == "INFO"
    assert re.search(r"logging:\n\s+# \[restart\]", EXAMPLE.read_text())


def test_example_has_no_dead_references_or_false_live_reload_claims():
    for path in [EXAMPLE, *sorted((ROOT / "app").glob("config*.py"))]:
        text = path.read_text()
        assert "candidate_a" not in text, path
        assert "read at use time" not in text.lower(), path
