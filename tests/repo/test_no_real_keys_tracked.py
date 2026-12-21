# SPDX-License-Identifier: Apache-2.0
"""No source file of the repository matches a real-key pattern.

The patterns are the image hygiene check's own list (scripts/image_hygiene.py KEY_PATTERNS + the AWS pair rule): one
oracle for the repository and the image. The repository holds no key-shaped literal at all, not even AWS's published
documentation placeholders; tests that need a realistic key build it at run time (tests/fakekeys.py).

Every real-shaped value below is BUILT AT RUN TIME, so this file itself never carries one.
"""
from __future__ import annotations

import os
import random
import re
import string
import subprocess
from pathlib import Path

import pytest

from scripts import image_hygiene
from tests.fakekeys import (
    AWS_KEY_ID_PREFIX,
    aws_access_key_id,
    aws_doc_example_access_key_id,
    aws_doc_example_secret_access_key,
    aws_secret_access_key,
)

ROOT = Path(__file__).resolve().parents[2]

# The live key material that repository tooling must never copy: `secret.key` (the master key file) and `secrets.d`
# (the encrypted credential store), and the copy verbs (`cp` / `install` / `rsync` / `scp`, and the `shutil.copy*`
# family). Each constant sits on its own line so no line of THIS file carries both a verb and a basename: the scan
# below reads this file too.
KEY_COPY_VERBS = ("cp", "install", "rsync", "scp", "shutil.copy")
KEY_MATERIAL_BASENAMES = ("secret.key", "secrets.d")


def _line_copies_key_material(line: str) -> bool:
    """One source line that both invokes a copy verb and names the key file or the encrypted-store dir.

    The short verbs match on word boundaries (so `cp` never matches the tail of `scp`); the `shutil.copy` prefix
    covers shutil.copy / copy2 / copyfile / copytree. A config kwarg naming the path (the probe form) is not a
    copy and is deliberately NOT matched."""
    has_verb = any(
        (verb in line) if verb.startswith("shutil.") else bool(re.search(rf"\b{verb}\b", line))
        for verb in KEY_COPY_VERBS
    )
    return has_verb and any(name in line for name in KEY_MATERIAL_BASENAMES)


def _key_copy_hits(paths: list[Path]) -> list[str]:
    """`file:line` for every line of every path that copies the live key material; never the line text."""
    hits: list[str] = []
    for path in paths:
        try:
            text = path.read_bytes().decode("utf-8", "replace")
        except OSError:
            continue
        for number, line in enumerate(text.splitlines(), start=1):
            if _line_copies_key_material(line):
                label = path.relative_to(ROOT) if path.is_relative_to(ROOT) else path
                hits.append(f"{label}:{number}")
    return hits


# Directories and files that are build output or local state, never source: skipped when there is no git index.
_SKIP_DIRS = {".git", "node_modules", "dist", "__pycache__", ".pytest_cache", ".venv", "venv", "exports"}
_SKIP_SUFFIXES = (".pyc", ".duckdb", ".jobs.duckdb")


def _walk_files(root: Path) -> list[Path]:
    files: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in _SKIP_DIRS)
        for name in sorted(filenames):
            if not (name.endswith(_SKIP_SUFFIXES) or ".duckdb" in name):
                files.append(Path(dirpath) / name)
    return files


def _tracked_files() -> list[Path]:
    """The files git tracks; when ROOT is not a git checkout, every source file found by walking it."""
    try:
        out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        return _walk_files(ROOT)
    names = [name for name in out.decode("utf-8", "surrogateescape").split("\0") if name]
    return [ROOT / name for name in names] if names else _walk_files(ROOT)


def _real_shaped_access_key_id() -> str:
    return aws_access_key_id("tracked")


def _real_shaped_secret() -> str:
    return aws_secret_access_key("tracked")


def _scan_files(files: list[Path], root: Path) -> tuple[int, list[str]]:
    """(files read, `path@offset (rule)` for every real-key pattern hit); never the matched text."""
    hits: list[str] = []
    read = 0
    for path in files:
        if not path.is_file() or path.stat().st_size > image_hygiene.MAX_CONTENT_BYTES:
            continue
        data = path.read_bytes()
        read += 1
        for rule, offset in image_hygiene.scan_bytes(data):
            hits.append(f"{path.relative_to(root)}@{offset} ({rule})")
    return read, hits


def test_no_tracked_file_matches_a_real_key_pattern():
    files = _tracked_files()
    assert len(files) > 100, "the file listing returned too few files to be the repository (could not look)"
    read, hits = _scan_files(files, ROOT)
    assert read > 100
    assert hits == [], "repository files carry real-shaped key material:\n" + "\n".join(hits)


def test_repository_scan_fails_on_a_planted_fake_key(tmp_path):
    """Negative control for the test above: the same listing and scan report a runtime-built fake key."""
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "clean.py").write_text("x = 1\n")
    (tmp_path / "src" / "leak.py").write_text(f"KEY = '{_real_shaped_access_key_id()}'\n")
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "node_modules" / "skipped.js").write_text(f"k = '{_real_shaped_access_key_id()}'\n")
    files = _walk_files(tmp_path)
    assert {f.name for f in files} == {"clean.py", "leak.py"}  # build output is skipped, source is listed
    read, hits = _scan_files(files, tmp_path)
    assert read == 2
    assert len(hits) == 1 and hits[0].startswith("src/leak.py@") and hits[0].endswith("(aws_access_key_id)")


@pytest.mark.parametrize(
    "rule,make",
    [
        ("aws_access_key_id", lambda: f"key = '{_real_shaped_access_key_id()}'"),
        ("aws_access_key_id", lambda: f" {_real_shaped_access_key_id().replace(AWS_KEY_ID_PREFIX, 'ASIA')} "),
        ("github_token", lambda: "token: gh" + "p_" + "".join(random.choice(string.ascii_letters + string.digits) for _ in range(36))),
        ("github_pat", lambda: "github" + "_pat_" + "".join(random.choice(string.ascii_letters + string.digits) for _ in range(40))),
        ("private_key_pem", lambda: "-----BEGIN " + "RSA PRIVATE KEY-----\nMIIE...\n"),
        ("private_key_pem", lambda: "-----BEGIN " + "OPENSSH PRIVATE KEY-----\n"),
        ("aws_secret_access_key", lambda: f"aws_secret_access_key = {_real_shaped_secret()}\n"),
    ],
)
def test_negative_control_real_shapes_are_caught(rule, make):
    assert rule in {r for r, _ in image_hygiene.scan_bytes(make().encode())}


@pytest.mark.parametrize(
    "text",
    [
        AWS_KEY_ID_PREFIX + "-N1-DIAG-KEY",     # a synthetic id: '-' makes it impossible as a real key
        AWS_KEY_ID_PREFIX + "-E2E-KEY-ID",
        "n1-store-key-id",
        AWS_KEY_ID_PREFIX.lower() + "abcdefghijklmnop",  # lowercase
        aws_doc_example_access_key_id(),                  # AWS documentation placeholder
        "aws_secret_access_key = " + aws_doc_example_secret_access_key(),
        "aws_access_key_id next to a sha " + "0123456789abcdef0123456789abcdef01234567",  # hex, not mixed case
        "ghp_short",
    ],
)
def test_synthetic_and_documented_values_pass(text):
    assert image_hygiene.scan_bytes(text.encode()) == []


def test_path_rules_name_every_forbidden_path():
    cases = {
        "app/data/secrets.d/google.enc.json": {"secret_store_dir", "encrypted_credential"},
        "data/secret.key": {"key_file"},
        "app/.env": {"dotenv"},
        ".env.local": {"dotenv"},
        "data/data/source_config.json": {"source_config"},
        "app/data/runtime-overlay.yaml": {"runtime_overlay"},
        "app/config.yaml": {"operator_config"},
        "root/.aws/credentials": {"aws_credentials_file"},
        "home/appuser/.ssh/id_ed25519": {"ssh_private_key"},
    }
    for path, rules in cases.items():
        assert set(image_hygiene.scan_path(path)) == rules, path
    # allowed: the packaged example config, a vendor test fixture key, a CA certificate
    assert image_hygiene.scan_path("app/config.example.yaml") == []
    assert image_hygiene.scan_path("usr/local/lib/python3.12/site-packages/tornado/test/test.key") == []
    assert image_hygiene.scan_path("etc/ssl/certs/Amazon_Root_CA_1.pem") == []


# ── no repository tooling copies the live key material ──────────────────────────────────────────────────────

def test_no_tracked_tooling_copies_live_key_material():
    """No non-Markdown repository file has a line that copies the master key file or the encrypted-store dir.
    Markdown is excluded because prose may describe the copy; a message names file:line, never the line text."""
    files = [p for p in _tracked_files() if p.is_file() and p.suffix.lower() != ".md"]
    assert len(files) > 100, "git ls-files returned too few files to be the repository (could not look)"
    hits = _key_copy_hits(files)
    assert hits == [], "tracked tooling copies live key material:\n" + "\n".join(hits)


def test_key_copy_scan_catches_a_synthetic_copy(tmp_path):
    """The scan's positive control: one synthetic copy line per verb is caught, and the probe kwarg form is not.
    Every line is built at RUN time, so this file carries no line that itself reads as a copy."""
    key_name = "secret" + ".key"
    store_name = "secrets" + ".d"
    destination = tmp_path / "landing"
    for index, verb in enumerate(KEY_COPY_VERBS):
        live = tmp_path / f"live-{index}"
        key_target = tmp_path / f"line-{index}.txt"
        key_target.write_text(f"{verb} {live}/{key_name} {destination}\n", encoding="utf-8")
        assert _key_copy_hits([key_target]) == [f"{key_target}:1"], verb
        store_target = tmp_path / f"line-{index}-store.txt"
        store_target.write_text(f"{verb} -r {live}/{store_name}/. {destination}/\n", encoding="utf-8")
        assert _key_copy_hits([store_target]) == [f"{store_target}:1"], verb
    # the probe form: a config kwarg naming either path is NOT a copy
    kwarg_target = tmp_path / "probe.txt"
    kwarg_target.write_text(
        f"secret_key_file = live / \"{key_name}\"\nsecret_store_dir = live / \"{store_name}\"\n",
        encoding="utf-8",
    )
    assert _key_copy_hits([kwarg_target]) == []
