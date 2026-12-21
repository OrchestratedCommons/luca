# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import re
from pathlib import Path

import pytest

pytestmark = pytest.mark.register

ROOT = Path(__file__).resolve().parents[2]
DOCKERFILE = ROOT / "Dockerfile"
ENTRYPOINT = ROOT / "entrypoint.sh"
DOCKERIGNORE = ROOT / ".dockerignore"
LICENSE = ROOT / "LICENSE"
NOTICE = ROOT / "NOTICE"
VERIFY = ROOT / "scripts" / "verify_image.sh"
PYPROJECT = ROOT / "pyproject.toml"


def _noncomment_lines(text: str) -> str:
    """Join lines that are not full-line comments."""
    out = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("#"):
            continue
        out.append(line.split("#", 1)[0])
    return "\n".join(out)


def test_base_is_py312_slim_not_alpine():
    txt = DOCKERFILE.read_text()
    assert "python:3.12-slim" in txt
    assert "alpine" not in _noncomment_lines(txt).lower()


def test_base_is_py312_slim_negative_control():
    seeded = "FROM python:3.12-alpine\n"
    assert "alpine" in _noncomment_lines(seeded).lower()


def test_non_root_user():
    txt = DOCKERFILE.read_text()
    assert re.search(r"useradd.*-u\s*10001", txt)
    assert re.search(r"^\s*USER\s+appuser", txt, re.M)


def test_non_root_negative_control():
    assert not re.search(r"^\s*USER\s+appuser", "FROM x\n", re.M)


def test_no_curl_installed():
    code = _noncomment_lines(DOCKERFILE.read_text()).lower()
    assert "curl" not in code


def test_no_curl_negative_control():
    seeded = "RUN apt-get install -y curl\n"
    assert "curl" in _noncomment_lines(seeded).lower()


def test_no_apt_gdal():
    code = _noncomment_lines(DOCKERFILE.read_text()).lower()
    for banned in ("gdal-bin", "libgdal-dev", "proj-bin", "libgeos-dev"):
        assert banned not in code


def test_no_apt_zstd_uses_python_zstandard():
    code = _noncomment_lines(DOCKERFILE.read_text())
    assert re.search(r"apt(-get)?\s+install[^\n]*\bzstd\b", code) is None
    assert "zstandard" in PYPROJECT.read_text()


def test_no_apt_zstd_negative_control():
    seeded = "RUN apt-get install -y zstd\n"
    assert re.search(r"apt(-get)?\s+install[^\n]*\bzstd\b", seeded) is not None


def test_data_not_baked():
    txt = DOCKERFILE.read_text()
    assert not re.search(r"COPY\s+\.?/?data", txt, re.I)
    assert not re.search(r"ADD\s+\.?/?data", txt, re.I)
    assert re.search(r'VOLUME\s*\[\s*"/data"\s*\]', txt)


def test_data_not_baked_negative_control():
    seeded = "COPY ./data /data\n"
    assert re.search(r"COPY\s+\.?/?data", seeded, re.I)


def test_healthcheck_calls_the_http_health_route_without_curl():
    # the probe must not start the CLI or read the dataset store every 30 s (see test_container_health_and_seed.py)
    code = _noncomment_lines(DOCKERFILE.read_text())
    assert "HEALTHCHECK" in code
    assert "/api/health" in code
    assert "doctor" not in code and "check-store" not in code
    assert "curl" not in code.lower()


def test_multistage_web_build():
    txt = DOCKERFILE.read_text()
    assert "node:24-slim AS web" in txt
    assert "COPY --from=web" in txt


def _dockerignore_rules(text: str) -> list[str]:
    return [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")]


def _copy_sources(dockerfile: str) -> set[str]:
    """The context paths the Dockerfile COPYs, e.g. `web`, `web/package.json`, `tests/e2e/vizgridWire.mjs`
    (stage copies `--from=` read no context)."""
    sources: set[str] = set()
    for line in _noncomment_lines(dockerfile).splitlines():
        parts = line.split()
        if not parts or parts[0].upper() != "COPY" or any(p.startswith("--from") for p in parts):
            continue
        for src in [p for p in parts[1:-1] if not p.startswith("--")]:
            sources.add(src.removeprefix("./").strip("/"))
    return sources


def _allowlist_problems(dockerignore: str, dockerfile: str) -> list[str]:
    rules = _dockerignore_rules(dockerignore)
    problems = []
    if not rules or rules[0] != "*":
        problems.append("first rule must be '*' (exclude everything)")
    allowed = {r[1:].rstrip("/") for r in rules if r.startswith("!")}
    copied = _copy_sources(dockerfile)
    # every "!" entry is a path the Dockerfile copies as such, and every copied path is let in by one of them
    # (itself or a folder above it: `web/package.json` is inside `!web/`)
    never_copied = allowed - copied
    not_allowed = {c for c in copied if not any(c == a or c.startswith(a + "/") for a in allowed)}
    if never_copied or not_allowed:
        problems.append(f"allowed but never copied {sorted(never_copied)}; copied but not allowed {sorted(not_allowed)}")
    return problems


def test_dockerignore_is_an_allowlist_matching_the_dockerfile_copies():
    # only what the Dockerfile COPYs enters the context; data/, .git/, config.yaml, keyfiles,
    # DuckDBs etc. are excluded by the leading '*', not by remembering to list them.
    assert _allowlist_problems(DOCKERIGNORE.read_text(), DOCKERFILE.read_text()) == []
    rules = _dockerignore_rules(DOCKERIGNORE.read_text())
    for pat in ("**/*.key", "**/.env", "**/secrets.d", "**/source_config.json", "**/config.yaml", "web/node_modules/"):
        assert pat in rules


def test_dockerignore_allowlist_negative_controls():
    dockerfile = DOCKERFILE.read_text()
    good = DOCKERIGNORE.read_text()
    # a denylist (no leading '*') fails
    assert _allowlist_problems(good.replace("\n*\n", "\n", 1), dockerfile)
    # an allowed entry the Dockerfile never copies (e.g. the whole data/ tree) fails
    assert _allowlist_problems(good + "\n!data/\n", dockerfile)
    # allowing the whole tests/ tree for one stage-1 file fails: the allowlist names the file itself
    assert _allowlist_problems(good + "\n!tests/\n", dockerfile)
    # a COPY of a file no "!" entry lets in fails
    assert _allowlist_problems(good, dockerfile + "\nCOPY tests/conftest.py /tests/conftest.py\n")


def test_entrypoint_set_eu_and_env_guarded_hydrate():
    txt = ENTRYPOINT.read_text()
    assert "set -eu" in txt
    assert "LUC_ANALYTICS_DISTRIBUTION_MANIFEST" in txt
    assert re.search(r'if \[ -n "\$\{LUC_ANALYTICS_DISTRIBUTION_MANIFEST', txt)


def test_entrypoint_runs_doctor_before_hydrate():
    txt = ENTRYPOINT.read_text()
    doctor_idx = txt.find("luc-analytics doctor")
    hydrate_idx = txt.find("luc-analytics hydrate")
    assert doctor_idx != -1
    assert hydrate_idx == -1 or doctor_idx < hydrate_idx


def test_license_is_apache_2():
    txt = LICENSE.read_text()
    assert "Apache License" in txt
    assert "Version 2.0" in txt
    assert "TERMS AND CONDITIONS" in txt


def test_notice_present():
    """NOTICE states provenance and independence; it makes no ownership claim (no copyright line)."""
    txt = NOTICE.read_text()
    assert txt.startswith("LUC Analytics\n")
    assert "This is an independent project." in txt
    assert "WRI does not\nendorse, support, maintain or warrant it." in txt
    assert "Copyright" not in txt


def test_pyproject_license_key():
    txt = PYPROJECT.read_text()
    assert "Apache-2.0" in txt


def test_size_ceiling_pinned():
    txt = VERIFY.read_text()
    assert "IMAGE_SIZE_CEILING_MB=3500" in txt
