# SPDX-License-Identifier: Apache-2.0
"""The image hygiene check FAILS an image that carries a planted real-shaped fake key and PASSES a clean one.

The planted images are built FROM scratch in a temp dir (no base pull, never pushed) and removed afterwards; every
real-shaped value is generated at run time (tests/fakekeys.py). The tests that build images skip when Docker is
not available; the directory-mode test needs no container engine. A full application image build takes minutes
and is not part of this file.
"""
from __future__ import annotations

import shutil
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

from tests.fakekeys import aws_access_key_id

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "image-hygiene.sh"
_docker = shutil.which("docker")


def _docker_ok() -> bool:
    return _docker is not None and subprocess.run([_docker, "info"], capture_output=True, timeout=60).returncode == 0


needs_docker = pytest.mark.skipif(not _docker_ok(), reason="Docker not available")


def _build(tmp_path: Path, files: dict[str, str], extra: str = "") -> str:
    ctx = tmp_path / f"ctx-{uuid.uuid4().hex[:8]}"
    ctx.mkdir()
    for rel, text in files.items():
        (ctx / "payload" / rel).parent.mkdir(parents=True, exist_ok=True)
        (ctx / "payload" / rel).write_text(text)
    (ctx / "Dockerfile").write_text(f"FROM scratch\nCOPY payload/ /\n{extra}\n")
    tag = f"luc-analytics-hygiene-control:{uuid.uuid4().hex[:10]}"
    subprocess.run([_docker, "build", "-q", "-t", tag, str(ctx)], check=True, capture_output=True, timeout=300)
    return tag


def _run(image: str) -> subprocess.CompletedProcess:
    return subprocess.run(["bash", str(SCRIPT), image], capture_output=True, text=True, timeout=600)


@pytest.fixture
def images():
    built: list[str] = []
    yield built
    for tag in built:
        subprocess.run([_docker, "image", "rm", "-f", tag], capture_output=True, timeout=120)


@needs_docker
def test_clean_image_passes(tmp_path, images):
    images.append(_build(tmp_path, {"app/ok.txt": "nothing to see\n", "app/config.example.yaml": "security: {}\n"}))
    r = _run(images[-1])
    assert r.returncode == 0, r.stdout + r.stderr
    assert "image-hygiene: PASS" in r.stdout
    # the two payload files + the engine's own /etc/hosts-style stubs: the denominator is stated, never zero
    import re as _re

    assert int(_re.search(r"files_read=(\d+)", r.stdout).group(1)) >= 2


@needs_docker
def test_planted_real_shaped_key_fails_by_name_without_echoing_it(tmp_path, images):
    key = aws_access_key_id("hygiene-file")
    images.append(_build(tmp_path, {"app/leak.py": f"KEY = '{key}'\n"}))
    r = _run(images[-1])
    assert r.returncode == 1, r.stdout + r.stderr
    assert "FORBIDDEN content /app/leak.py@" in r.stdout and "(rule aws_access_key_id)" in r.stdout
    assert key not in r.stdout + r.stderr


@needs_docker
def test_forbidden_paths_fail_by_name(tmp_path, images):
    images.append(
        _build(
            tmp_path,
            {
                "data/secret.key": "not-a-real-key\n",
                "data/data/secrets.d/google.enc.json": "{}\n",
                "app/.env": "X=1\n",
                "app/config.yaml": "security: {}\n",
                "data/data/source_config.json": "{}\n",
                "data/data/runtime-overlay.yaml": "analysis: {}\n",
            },
        )
    )
    r = _run(images[-1])
    assert r.returncode == 1
    for rule in ("key_file", "secret_store_dir", "encrypted_credential", "dotenv", "operator_config", "source_config", "runtime_overlay"):
        assert f"(rule {rule})" in r.stdout, rule


@needs_docker
def test_credential_baked_into_env_fails(tmp_path, images):
    key = aws_access_key_id("hygiene-env")
    images.append(_build(tmp_path, {"app/ok.txt": "x\n"}, extra=f"ENV AWS_ACCESS_KEY_ID={key}"))
    r = _run(images[-1])
    assert r.returncode == 1
    assert "FORBIDDEN config Env[AWS_ACCESS_KEY_ID]" in r.stdout
    assert key not in r.stdout + r.stderr


@needs_docker
def test_missing_image_is_could_not_look_not_pass():
    r = _run("luc-analytics-hygiene-control:does-not-exist")
    assert r.returncode == 2
    assert "COULD NOT LOOK" in r.stderr
    assert "PASS" not in r.stdout


def test_dir_mode_scans_every_file(tmp_path):
    (tmp_path / "tree" / "sub").mkdir(parents=True)
    (tmp_path / "tree" / "sub" / "a.txt").write_text("id " + aws_access_key_id("hygiene-dir") + "\n")
    r = subprocess.run([sys.executable, str(ROOT / "scripts" / "image_hygiene.py"), "--dir", str(tmp_path / "tree")],
                       capture_output=True, text=True, timeout=60)
    assert r.returncode == 1
    assert "FORBIDDEN content /sub/a.txt@3 (rule aws_access_key_id)" in r.stdout


def test_scan_removes_the_handle_container_with_its_anonymous_volumes(monkeypatch):
    # the app image declares VOLUME /data, so `create` makes an anonymous volume that a plain `rm -f` leaves behind
    from scripts import image_hygiene as ih

    calls: list[list[str]] = []

    class _Proc:
        stdout = None

        def __init__(self, argv, **_kw):
            calls.append(argv)
            self.stdout = open(__file__, "rb")

        def wait(self, timeout=None):
            return 0

    def _run(argv, **_kw):
        calls.append(argv)
        return subprocess.CompletedProcess(argv, 0, stdout="cid123\n", stderr="")

    monkeypatch.setattr(ih, "scan_image_config", lambda engine, image, report: "sha256:x")
    monkeypatch.setattr(ih, "scan_tar_stream", lambda stream, report, all_content=False: None)
    monkeypatch.setattr(ih.subprocess, "run", _run)
    monkeypatch.setattr(ih.subprocess, "Popen", _Proc)
    ih.scan_image("docker", "img:tag", ih.Report(findings=[]))
    removes = [c for c in calls if c[1:2] == ["rm"]]
    assert removes and all("-v" in c and c[-1] == "cid123" for c in removes)
