# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import importlib.util
import pathlib

_SPEC = importlib.util.spec_from_file_location(
    "check_oss_notices",
    pathlib.Path(__file__).resolve().parent.parent.parent / "scripts" / "check_oss_notices.py",
)
assert _SPEC is not None and _SPEC.loader is not None
con = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(con)


def test_all_first_party_source_has_spdx_header():
    assert con.check_headers() == []


def test_notices_cover_all_runtime_deps():
    assert con.check_notices_cover_runtime_deps() == []


def test_runtime_web_dep_names_excludes_transitive(tmp_path):
    package_json_path = tmp_path / "package.json"
    package_json_path.write_text('{"dependencies": {"react": "^18.0.0"}}\n', encoding="utf-8")

    names = con._runtime_web_dep_names(package_json_path)
    assert names == {"react"}


def test_check_headers_fails_when_header_is_missing_negative_control(tmp_path):
    tests_dir = tmp_path / "tests"
    tests_dir.mkdir(parents=True)
    missing = tests_dir / "missing.py"
    missing.write_text("def f():\n    return 1\n", encoding="utf-8")

    offenders = con.check_headers(repo_root=tmp_path)
    assert offenders == ["tests/missing.py"]


def test_notices_checker_fails_on_unnoticed_runtime_dep_negative_control(tmp_path):
    pyproject_path = tmp_path / "pyproject.toml"
    pyproject_path.write_text(
        '[project]\ndependencies = ["fastapi>=0.111", "newpkg>=1"]\n',
        encoding="utf-8",
    )

    web_dir = tmp_path / "web"
    web_dir.mkdir(parents=True)
    package_json_path = web_dir / "package.json"
    package_json_path.write_text('{"dependencies": {"react": "^18.0.0"}}\n', encoding="utf-8")

    notices_path = tmp_path / "THIRD-PARTY-NOTICES.md"
    notices_path.write_text(
        "\n".join(
            [
                "# THIRD-PARTY-NOTICES",
                "",
                "| Package | Version | SPDX license | Attribution | Note |",
                "| --- | --- | --- | --- | --- |",
                "| fastapi | 0.111.0 | MIT | Example | |",
                "| react | 18.3.1 | MIT | Example | |",
                "",
            ]
        ),
        encoding="utf-8",
    )

    offenders = con.check_notices_cover_runtime_deps(
        repo_root=tmp_path,
        pyproject_path=pyproject_path,
        package_json_path=package_json_path,
        notices_path=notices_path,
    )
    assert offenders == ["newpkg"]
