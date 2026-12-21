# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

from pathlib import Path

import pytest

from tests.structural_checks import (
    ByteContentOfTestFilesCheck,
    DelegationCheck,
    OpenAPIRequiredParameterCheck,
    SingleRealizationCheck,
    StructuralCheckFailure,
    WitnessProvenanceCheck,
    run_structural_checks,
)


def test_delegation_ast_check_with_negative_control(tmp_path: Path):
    good = tmp_path / "delegation_good.py"
    good.write_text(
        """

def helper_fetch(url):
    return {"url": url}


def load(url):
    return helper_fetch(url)
""",
        encoding="utf-8",
    )

    bad = tmp_path / "delegation_bad.py"
    bad.write_text(
        """

def helper_fetch(url):
    return {"url": url}


def load(url):
    return fetch(url)
""",
        encoding="utf-8",
    )

    run_structural_checks(
        [
            DelegationCheck(
                check_id="SC-1",
                file=str(good),
                helper_call_names=("helper_fetch",),
                forbidden_call_names=("fetch",),
            )
        ]
    )

    with pytest.raises(StructuralCheckFailure) as exc:
        run_structural_checks(
            [
                DelegationCheck(
                    check_id="SC-1",
                    file=str(bad),
                    helper_call_names=("helper_fetch",),
                    forbidden_call_names=("fetch",),
                )
            ]
        )
    text = str(exc.value)
    assert str(bad) in text
    assert "[SC-1]" in text
    assert "direct call" in text


def _seed_sc2_package(tmp_path: Path) -> tuple[str, Path, Path]:
    app_dir = tmp_path / "app"
    foo_dir = app_dir / "foo"
    foo_dir.mkdir(parents=True)
    (app_dir / "__init__.py").write_text("", encoding="utf-8")
    (foo_dir / "__init__.py").write_text("", encoding="utf-8")

    (foo_dir / "constants.py").write_text(
        """
BASE = "/api/lists/"
MID = "{listId}"
TAIL = "/locations/{locationId}/alert-window/pair"
TARGET = BASE + MID + TAIL
""",
        encoding="utf-8",
    )

    (foo_dir / "service.py").write_text(
        """
from app.foo.constants import TARGET


def request_twice():
    return fetch_json(TARGET)
""",
        encoding="utf-8",
    )
    return "/api/lists/{listId}/locations/{locationId}/alert-window/pair", app_dir, foo_dir


def test_single_realization_ast_plus_import_graph(tmp_path: Path):
    target, app_dir, foo_dir = _seed_sc2_package(tmp_path)

    good = app_dir / "client_good.py"
    good.write_text(
        """
from app.foo.constants import TARGET


def request_once():
    return fetch_json(TARGET)
""",
        encoding="utf-8",
    )

    bad = app_dir / "client_bad.py"
    bad.write_text(
        """
from app.foo.constants import TARGET
from app.foo.service import request_twice


def request_once():
    return fetch_json(TARGET)


def fanout():
    return request_twice()
""",
        encoding="utf-8",
    )

    run_structural_checks(
        [
            SingleRealizationCheck(
                check_id="SC-2",
                entry_file=str(good),
                target_call_names=("fetch_json",),
                target_value=target,
                project_root=str(tmp_path),
            )
        ]
    )

    with pytest.raises(StructuralCheckFailure) as exc:
        run_structural_checks(
            [
                SingleRealizationCheck(
                    check_id="SC-2",
                    entry_file=str(bad),
                    target_call_names=("fetch_json",),
                    target_value=target,
                    project_root=str(tmp_path),
                )
            ]
        )
    text = str(exc.value)
    assert str(foo_dir / "service.py") in text
    assert "[SC-2]" in text
    assert "expected 1" in text


@pytest.mark.parametrize(
    ("label", "import_stmt", "fanout_call"),
    [
        ("abs_module", "import app.foo.service", "app.foo.service.request_twice()"),
        ("abs_module_alias", "import app.foo.service as svc", "svc.request_twice()"),
        ("abs_package_name", "from app.foo import service", "service.request_twice()"),
        ("abs_package_name_alias", "from app.foo import service as svc", "svc.request_twice()"),
        ("rel_module", "from .service import request_twice", "request_twice()"),
        ("rel_module_alias", "from .service import request_twice as rt", "rt()"),
        ("rel_package_name", "from . import service", "service.request_twice()"),
        ("rel_package_name_alias", "from . import service as svc", "svc.request_twice()"),
    ],
)
def test_import_form_matrix_negative_controls(
    tmp_path: Path,
    label: str,
    import_stmt: str,
    fanout_call: str,
):
    target, _, foo_dir = _seed_sc2_package(tmp_path)

    planted = foo_dir / f"client_{label}.py"
    planted.write_text(
        f"""
from app.foo.constants import TARGET
{import_stmt}


def request_once():
    return fetch_json(TARGET)


def fanout():
    return {fanout_call}
""",
        encoding="utf-8",
    )

    with pytest.raises(StructuralCheckFailure) as exc:
        run_structural_checks(
            [
                SingleRealizationCheck(
                    check_id="SC-2",
                    entry_file=str(planted),
                    target_call_names=("fetch_json",),
                    target_value=target,
                    project_root=str(tmp_path),
                )
            ]
        )
    text = str(exc.value)
    assert str(foo_dir / "service.py") in text
    assert "[SC-2]" in text
    assert "expected 1" in text


def test_requiredness_schema_check_with_negative_control(tmp_path: Path):
    good = tmp_path / "openapi_good.yaml"
    good.write_text(
        """
openapi: 3.1.0
paths:
  /api/items:
    get:
      parameters:
        - in: query
          name: list_id
          required: true
          schema: {type: string}
""",
        encoding="utf-8",
    )

    bad = tmp_path / "openapi_bad.yaml"
    bad.write_text(
        """
openapi: 3.1.0
paths:
  /api/items:
    get:
      parameters:
        - in: query
          name: list_id
          required: false
          schema: {type: string}
""",
        encoding="utf-8",
    )

    run_structural_checks(
        [
            OpenAPIRequiredParameterCheck(
                check_id="SC-3",
                openapi_path=str(good),
                api_path="/api/items",
                method="get",
                parameter_name="list_id",
            )
        ]
    )

    with pytest.raises(StructuralCheckFailure) as exc:
        run_structural_checks(
            [
                OpenAPIRequiredParameterCheck(
                    check_id="SC-3",
                    openapi_path=str(bad),
                    api_path="/api/items",
                    method="get",
                    parameter_name="list_id",
                )
            ]
        )
    text = str(exc.value)
    assert str(bad) in text
    assert "required: true" in text


def test_byte_content_scan_with_negative_control(tmp_path: Path):
    clean = tmp_path / "clean_test.py"
    clean.write_text(
        """

def test_ok():
    payload = "short-text"
    assert payload == "short-text"
""",
        encoding="utf-8",
    )

    bad = tmp_path / "vendored_bytes_test.py"
    bad.write_text(
        """

def test_not_ok():
    payload = "QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB"
    assert payload
""",
        encoding="utf-8",
    )

    run_structural_checks(
        [
            ByteContentOfTestFilesCheck(
                check_id="SC-4",
                files=(str(clean),),
                min_base64_payload_chars=120,
            )
        ]
    )

    with pytest.raises(StructuralCheckFailure) as exc:
        run_structural_checks(
            [
                ByteContentOfTestFilesCheck(
                    check_id="SC-4",
                    files=(str(bad),),
                    min_base64_payload_chars=120,
                )
            ]
        )
    text = str(exc.value)
    assert str(bad) in text
    assert "base64-like payload" in text


def test_witness_provenance_identity_negative_control():
    class Witness:
        pass

    registry = [Witness()]

    def good_witness() -> object:
        return registry[0]

    def bad_witness() -> object:
        return Witness()

    run_structural_checks(
        [
            WitnessProvenanceCheck(
                check_id="SC-5",
                witness_factory=good_witness,
                registry_factory=lambda: registry,
                owner_module=__name__,
                witness_label="good witness",
            )
        ]
    )

    with pytest.raises(StructuralCheckFailure) as exc:
        run_structural_checks(
            [
                WitnessProvenanceCheck(
                    check_id="SC-5",
                    witness_factory=bad_witness,
                    registry_factory=lambda: registry,
                    owner_module=__name__,
                    witness_label="bad witness",
                )
            ]
        )
    text = str(exc.value)
    assert "[SC-5]" in text
    assert "identity-equal" in text
