# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import re


def _forbidden_token() -> str:
    return "-".join(("react", "leaflet"))


def test_no_removed_web_binding_refs_remain() -> None:
    from tests.source_scan import grep_tree

    hits = grep_tree(re.escape(_forbidden_token()), [
        "web/src", "web/package.json", "web/package-lock.json", "scripts", "tests", "THIRD-PARTY-NOTICES.md",
    ])
    assert hits == [], "\n".join(hits)


def test_scan_finds_a_planted_reference(tmp_path, monkeypatch) -> None:
    from tests import source_scan

    (tmp_path / "x.ts").write_text(f"import {{ MapContainer }} from '{_forbidden_token()}';\n")
    monkeypatch.setattr(source_scan, "ROOT", tmp_path)
    assert source_scan.grep_tree(re.escape(_forbidden_token()), ["."]) != []
