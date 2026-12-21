# SPDX-License-Identifier: Apache-2.0
"""Characterization: pre-refusal CRS choices/hint are not published by any endpoint.

This records current provenance behavior, it does not prescribe it. If a pre-flight endpoint is
added, update this characterization to the new ground truth rather than deleting it.
"""
from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
UPLOADS_ROUTER = REPO_ROOT / 'app' / 'api' / 'routers' / 'uploads.py'
CONTRACT = REPO_ROOT / 'app' / 'ingest' / 'contract.py'
RESULTS_TS = REPO_ROOT / 'web' / 'src' / 'types' / 'results.ts'


def test_uploads_router_exposes_no_pre_refusal_choices_or_hint_surface():
    src = UPLOADS_ROUTER.read_text(encoding='utf-8')

    # The upload router accepts an optional source_crs declaration but does not publish
    # source_crs choices/hint before a refusal payload exists.
    assert 'source_crs_choices' not in src
    assert 'detect_source_crs_need' not in src
    assert 'max_abs_coordinate' not in src


def test_contract_derives_choices_and_hint_inside_refusal_paths():
    src = CONTRACT.read_text(encoding='utf-8')

    assert 'need = detect_source_crs_need(' in src
    assert re.search(
        r'raise SourceCRSRequiredError\(\s*"these coordinates are not latitude/longitude;'
        r'.*?detail=\{\*\*need,\s*"choices":\s*list\(cfg\.ingest\.source_crs_choices\)\}',
        src,
        flags=re.DOTALL,
    )

    # Invalid declaration refusals publish the rejected value + choices, with no hint field.
    assert re.search(
        r'raise SourceCRSInvalidError\(\s*f?".*?"\s*,\s*detail=\{"source_crs":\s*declared,\s*"choices":\s*choices\}',
        src,
        flags=re.DOTALL,
    )


def test_wire_shapes_pin_refusal_detail_contract_for_choices_and_hint():
    src = RESULTS_TS.read_text(encoding='utf-8')

    assert re.search(r'export interface SourceCrsRequiredDetail \{[^}]*hint: string \| null;[^}]*choices: string\[];', src, flags=re.DOTALL)
    assert re.search(r'export interface SourceCrsInvalidDetail \{[^}]*source_crs: string;[^}]*choices: string\[];[^}]*\}', src, flags=re.DOTALL)
