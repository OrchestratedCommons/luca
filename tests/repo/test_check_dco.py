# SPDX-License-Identifier: Apache-2.0
"""The DCO check fails unsafe commits, skips merges, and its workflow stays fork-safe.

The git histories here are throwaway repositories in `tmp_path`. The workflow assertions read the real file:
`on:` is loaded from either spelling because PyYAML reads the bare key as the boolean True, and the two
forbidden literals are checked on the raw text. The workflow runs the pull request's own copy of itself and
of the script, so a pull request that edits either one can change its own result; the workflow header says
so, and a reviewer must read those paths rather than trust a green result alone.
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "check_dco.py"
WORKFLOW = ROOT / ".github" / "workflows" / "pr-checks.yml"

pytestmark = pytest.mark.skipif(
    subprocess.run(["git", "--version"], capture_output=True).returncode != 0,
    reason="git is not available",
)

_ENV = {
    key: value
    for key, value in os.environ.items()
    if not key.startswith(("GIT_AUTHOR_", "GIT_COMMITTER_"))
}
_ENV.update({"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"})
_SIGNOFF = "Signed-off-by: Test Author <author@example.com>"


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=repo, env=_ENV, check=True, capture_output=True, text=True
    ).stdout


def _repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "main")
    _git(repo, "config", "user.name", "Test Author")
    _git(repo, "config", "user.email", "author@example.com")
    _git(repo, "config", "commit.gpgsign", "false")
    return repo


def _commit(repo: Path, message: str, filename: str) -> str:
    (repo / filename).write_text(message, encoding="utf-8")
    _git(repo, "add", filename)
    _git(repo, "commit", "-q", "-m", message)
    return _git(repo, "rev-parse", "HEAD").strip()


def _run(repo: Path, base: str, head: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), base, head],
        cwd=repo,
        env=_ENV,
        capture_output=True,
        text=True,
    )


def test_signed_commit_passes(tmp_path: Path) -> None:
    repo = _repo(tmp_path)
    base = _commit(repo, "Base commit\n\n" + _SIGNOFF + "\n", "base.txt")
    head = _commit(repo, "Signed change\n\n" + _SIGNOFF + "\n", "change.txt")
    result = _run(repo, base, head)
    assert result.returncode == 0, result.stdout + result.stderr


def test_missing_trailer_fails(tmp_path: Path) -> None:
    repo = _repo(tmp_path)
    base = _commit(repo, "Base commit\n\n" + _SIGNOFF + "\n", "base.txt")
    head = _commit(repo, "Unsigned change\n", "change.txt")
    result = _run(repo, base, head)
    assert result.returncode == 1, result.stdout + result.stderr
    assert result.stdout.split()[0] == head[:12]
    assert "missing Signed-off-by" in result.stdout


def test_trailer_with_another_email_fails(tmp_path: Path) -> None:
    repo = _repo(tmp_path)
    base = _commit(repo, "Base commit\n\n" + _SIGNOFF + "\n", "base.txt")
    head = _commit(
        repo,
        "Wrong signer\n\nSigned-off-by: Somebody Else <other@example.com>\n",
        "change.txt",
    )
    result = _run(repo, base, head)
    assert result.returncode == 1, result.stdout + result.stderr
    assert result.stdout.split()[0] == head[:12]
    assert "no Signed-off-by trailer matches" in result.stdout


def test_merge_commit_without_trailer_is_skipped(tmp_path: Path) -> None:
    repo = _repo(tmp_path)
    base = _commit(repo, "Base commit\n\n" + _SIGNOFF + "\n", "base.txt")
    _git(repo, "checkout", "-q", "-b", "feature")
    _commit(repo, "Feature commit\n\n" + _SIGNOFF + "\n", "feature.txt")
    _git(repo, "checkout", "-q", "main")
    _commit(repo, "Main commit\n\n" + _SIGNOFF + "\n", "main.txt")
    _git(repo, "merge", "-q", "--no-ff", "feature", "-m", "Merge feature")
    head = _git(repo, "rev-parse", "HEAD").strip()
    result = _run(repo, base, head)
    assert result.returncode == 0, result.stdout + result.stderr


def _triggers(data: dict) -> set[str]:
    trigger = data.get("on", data.get(True))
    if isinstance(trigger, str):
        return {trigger}
    return set(trigger)


def test_workflow_has_a_fork_safe_dco_job() -> None:
    raw = WORKFLOW.read_text(encoding="utf-8")
    data = yaml.safe_load(raw)
    assert _triggers(data) == {"pull_request"}
    job = data["jobs"]["dco"]
    assert job["permissions"]["contents"] == "read"
    assert "no secret" in raw.lower()
    assert "pull_request_target" not in raw
    assert "secrets." not in raw
