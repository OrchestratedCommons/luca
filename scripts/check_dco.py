# SPDX-License-Identifier: Apache-2.0
"""Require a matching Developer Certificate of Origin sign-off on every pull-request commit.

For each non-merge commit in `<base>..<head>`, a `Signed-off-by: Name <email>` trailer must be present
whose email equals the commit author email (case-insensitive). Merge commits are skipped because the
commits they bring in are checked individually. That does not make a merge commit's own content safe: a
conflict resolution or an evil merge can add content that no checked commit introduced, so a reviewer must
still read a merge commit's diff. The script reads git history only; it uses no network and no secret. It
prints one line per failing commit and exits 1 when any commit fails, 0 otherwise.
"""
from __future__ import annotations

import re
import subprocess
import sys

TRAILER = re.compile(r"^Signed-off-by:\s*.+?<([^<>]+)>\s*$", re.IGNORECASE | re.MULTILINE)


def _git(*args: str) -> str:
    return subprocess.run(
        ["git", *args],
        check=True,
        capture_output=True,
        text=True,
    ).stdout


def _commits(base: str, head: str) -> list[str]:
    out = _git("rev-list", "--no-merges", f"{base}..{head}")
    return [line for line in out.splitlines() if line]


def _commit_details(sha: str) -> tuple[str, str, str]:
    out = _git("show", "-s", "--format=%H%x00%ae%x00%B", sha)
    full_sha, author_email, body = out.split("\0", 2)
    return full_sha, author_email, body


def check(base: str, head: str) -> list[str]:
    """Return one `short-sha reason` line for every failing commit in base..head."""
    problems: list[str] = []
    for sha in _commits(base, head):
        full_sha, author_email, body = _commit_details(sha)
        signoff_emails = [match.group(1).strip().lower() for match in TRAILER.finditer(body)]
        if author_email.strip().lower() in signoff_emails:
            continue
        reason = (
            "missing Signed-off-by trailer"
            if not signoff_emails
            else "no Signed-off-by trailer matches the author email"
        )
        problems.append(f"{full_sha[:12]} {reason}")
    return problems


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 2:
        print("usage: check_dco.py <base> <head>", file=sys.stderr)
        return 2
    try:
        problems = check(args[0], args[1])
    except subprocess.CalledProcessError as exc:
        print(f"could not read git history: {exc}", file=sys.stderr)
        return 2
    for problem in problems:
        print(problem)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
