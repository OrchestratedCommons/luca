#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Image hygiene gate: does a container image carry a secret?

The Docker image must be safe to distribute and must never carry a real (or test) credential.
This gate FAILS BY NAME on

  forbidden PATHS  the secret store (secrets.d/, *.enc.json), key files (*.key), .env files, source_config.json,
                   the runtime overlay (runtime-overlay*.yaml), an operator config.yaml, AWS / SSH credential files;
  forbidden CONTENT  AWS access key ids (an AWS key prefix + 16), GitHub tokens (gh[opsu]_..., github_pat_...),
                   PEM private keys, a 40-character AWS secret next to an access-key marker;
  the image CONFIG  the same content rules over its ENV, labels and build history (a key baked by `ENV` or a
                   `RUN` line never shows up as a file).

A finding names the rule and the location, never the matched text. Exit codes: 0 PASS (looked, nothing found; the
line states how many files were read), 1 FAIL (findings), 2 COULD NOT LOOK (no engine, image missing, unreadable
export) — never reported as a pass.

    scripts/image-hygiene.sh <image>             # docker (or podman) create + export, streamed, nothing extracted
    python3 scripts/image_hygiene.py --tar rootfs.tar
    python3 scripts/image_hygiene.py --dir <tree>

The key patterns below are the ONE oracle: tests/repo/test_no_real_keys_tracked.py applies the same list to every source
file of the repository. The repository holds no key-shaped literal; this module spells the key prefixes from code
points for that reason.
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import IO, Iterable

# The AWS access-key-id and AWS documentation-secret prefixes are spelled from code points so this file carries no
# key-shaped literal (the repository-wide scan would otherwise flag the scanner itself).
_AWS_ID_PREFIX = bytes((65, 75, 73, 65)).decode()
_AWS_DOC_SECRET_PREFIX = bytes((119, 74, 97, 108, 114, 88)).decode()

# ── the ONE list of real-key patterns (also used by the repository scan test) ──────────────────────────────
KEY_PATTERNS: list[tuple[str, re.Pattern[bytes]]] = [
    ("aws_access_key_id", re.compile(rb"(?<![A-Z0-9])(?:" + _AWS_ID_PREFIX.encode() + rb"|ASIA)[0-9A-Z]{16}(?![A-Z0-9])")),
    ("github_token", re.compile(rb"(?<![A-Za-z0-9_])gh[opsu]_[A-Za-z0-9]{36,}")),
    ("github_pat", re.compile(rb"(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{22,}")),
    ("private_key_pem", re.compile(rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----")),
]
# a 40-character AWS secret access key NEXT TO an access-key marker (an id, or the variable/option name)
_AWS_ANCHOR = re.compile(
    rb"(?:" + _AWS_ID_PREFIX.encode() + rb"|ASIA)[0-9A-Z]{16}|aws_access_key_id|aws_secret_access_key|secret_access_key",
    re.IGNORECASE,
)
_AWS_SECRET40 = re.compile(rb"(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])")
_PAIR_WINDOW = 200

# AWS's own documentation placeholders (published, non-functional), built from parts for the reason given above.
ALLOWED_LITERALS: frozenset[bytes] = frozenset({
    (_AWS_ID_PREFIX + "IOSFODNN7EXAMPLE").encode(),
    (_AWS_DOC_SECRET_PREFIX + "UtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY").encode(),
})

# third-party PUBLIC test fixtures that ship inside installed packages (a PEM private key in a library's own test
# suite, e.g. tornado/test/test.key); allowed for the private_key_pem / key_file rules ONLY, and only there.
THIRD_PARTY_TEST_FIXTURES: tuple[str, ...] = (
    "usr/local/lib/python3*/site-packages/*/test/*",
    "usr/local/lib/python3*/site-packages/*/tests/*",
    "usr/lib/python3*/*/test/*",
)

# ── forbidden paths ────────────────────────────────────────────────────────────────────────────────────────
# (rule, predicate over the PurePosixPath relative to the image root)
def _in_app_roots(p: PurePosixPath) -> bool:
    return bool(p.parts) and p.parts[0] in {"app", "data", "home", "root", "srv", "opt", "tmp", "run"} or str(p).startswith(("var/tmp/", "etc/luc-analytics/"))


PATH_RULES: list[tuple[str, callable]] = [  # type: ignore[valid-type]
    ("secret_store_dir", lambda p: "secrets.d" in p.parts),
    ("encrypted_credential", lambda p: p.name.endswith(".enc.json")),
    ("key_file", lambda p: p.name.endswith(".key") or p.name == "secret.key"),
    ("dotenv", lambda p: p.name == ".env" or p.name.startswith(".env.")),
    ("source_config", lambda p: p.name == "source_config.json"),
    ("runtime_overlay", lambda p: p.name.startswith("runtime-overlay") and p.suffix in {".yaml", ".yml"}),
    ("operator_config", lambda p: p.name == "config.yaml" and _in_app_roots(p)),
    ("aws_credentials_file", lambda p: len(p.parts) >= 2 and p.parts[-2] == ".aws" and p.name in {"credentials", "config"}),
    ("ssh_private_key", lambda p: p.name in {"id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"}),
]
_FIXTURE_TOLERANT = {"key_file", "private_key_pem"}

MAX_CONTENT_BYTES = 64 * 1024 * 1024

# CONTENT rules read every file under these trees (the application, its data volume, home dirs, scratch, /etc and
# local scripts): that is where a secret of OURS can land (COPY, a RUN that writes one, a seeded volume). Everything
# else is the base image and installed third-party packages (python stdlib + site-packages, Debian /usr, /lib): PATH
# rules still apply to every entry there, but their content is not read. A full read takes about 41 s and yields
# only vendor documentation placeholders (botocore examples) and PEM header string constants in library code
# (cryptography, duckdb). The PASS line reports both counts (files_read, vendor_files).
CONTENT_TREES: tuple[str, ...] = (
    "app/", "data/", "home/", "root/", "srv/", "opt/", "tmp/", "var/tmp/", "run/", "etc/",
    "usr/local/bin/", "usr/local/etc/",
)


def _content_scoped(rel: str) -> bool:
    return rel.startswith(CONTENT_TREES)


@dataclass(frozen=True)
class Finding:
    kind: str       # "path" | "content" | "config"
    rule: str
    where: str      # a path (+ offset) or an image-config field; NEVER the matched text

    def line(self) -> str:
        return f"FORBIDDEN {self.kind} {self.where} (rule {self.rule})"


def _rel(name: str) -> str:
    """A tar member / walk name relative to the image root: drop a leading './' and '/' (never other dots: '.env')."""
    while name.startswith("./"):
        name = name[2:]
    return name.lstrip("/")


def _is_fixture(path: str) -> bool:
    return any(fnmatch.fnmatch(path, pat) for pat in THIRD_PARTY_TEST_FIXTURES)


def _mixed_case(token: bytes) -> bool:
    return any(65 <= b <= 90 for b in token) and any(97 <= b <= 122 for b in token)


def scan_bytes(data: bytes) -> list[tuple[str, int]]:
    """(rule, offset) for every real-key pattern hit in `data`; never returns the matched text."""
    hits: list[tuple[str, int]] = []
    for rule, pattern in KEY_PATTERNS:
        for m in pattern.finditer(data):
            if m.group(0) in ALLOWED_LITERALS:
                continue
            hits.append((rule, m.start()))
    for anchor in _AWS_ANCHOR.finditer(data):
        if anchor.group(0) in ALLOWED_LITERALS:
            continue
        lo, hi = max(0, anchor.start() - _PAIR_WINDOW), anchor.end() + _PAIR_WINDOW
        for m in _AWS_SECRET40.finditer(data, lo, hi):
            token = m.group(0)
            # a real secret is mixed-case base64-ish; a git sha / hex digest is not
            if token not in ALLOWED_LITERALS and _mixed_case(token):
                hits.append(("aws_secret_access_key", m.start()))
                break
    return hits


def scan_path(rel: str) -> list[str]:
    p = PurePosixPath(_rel(rel))
    rules = []
    for rule, pred in PATH_RULES:
        if pred(p):
            if rule in _FIXTURE_TOLERANT and _is_fixture(str(p)):
                continue
            rules.append(rule)
    return rules


@dataclass
class Report:
    findings: list[Finding]
    entries: int = 0
    files_read: int = 0
    vendor_files: int = 0


def _scan_member(name: str, read: callable, size: int, report: Report, *, all_content: bool = False) -> None:  # type: ignore[valid-type]
    rel = _rel(name)
    for rule in scan_path(rel):
        report.findings.append(Finding("path", rule, "/" + rel))
    if not all_content and not _content_scoped(rel):
        report.vendor_files += 1
        return
    if size > MAX_CONTENT_BYTES:
        report.findings.append(Finding("content", "unscanned_oversize_file", "/" + rel))
        return
    data = read()
    report.files_read += 1
    for rule, offset in scan_bytes(data):
        if rule == "private_key_pem" and _is_fixture(rel):
            continue
        report.findings.append(Finding("content", rule, f"/{rel}@{offset}"))


def scan_tar_stream(stream: IO[bytes], report: Report, *, all_content: bool = False) -> None:
    with tarfile.open(fileobj=stream, mode="r|*") as tf:
        for member in tf:
            report.entries += 1
            rel = _rel(member.name)
            if member.isdir():
                if "secrets.d" in PurePosixPath(rel).parts:  # an EMPTY secret-store dir is still the store
                    report.findings.append(Finding("path", "secret_store_dir", "/" + rel + "/"))
                continue
            if not member.isfile():  # links and specials: the name is judged, there is no content to read
                for rule in scan_path(rel):
                    report.findings.append(Finding("path", rule, "/" + rel))
                continue
            fh = tf.extractfile(member)
            _scan_member(rel, (lambda fh=fh: fh.read() if fh else b""), member.size, report, all_content=all_content)


def scan_dir(root: Path, report: Report) -> None:
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d != ".git"]
        for fn in filenames:
            full = Path(dirpath) / fn
            if full.is_symlink() or not full.is_file():
                continue
            report.entries += 1
            rel = full.relative_to(root).as_posix()
            _scan_member(rel, full.read_bytes, full.stat().st_size, report, all_content=True)  # a tree (build context, fixture): every file is ours


def _engine(explicit: str | None) -> str | None:
    candidates = [explicit] if explicit else ["docker", "podman"]
    for c in candidates:
        if c and shutil.which(c):
            if subprocess.run([c, "info"], capture_output=True, timeout=60).returncode == 0:
                return c
    return None


def scan_image_config(engine: str, image: str, report: Report) -> str:
    """Scan ENV, labels and history of the image; returns the image id."""
    insp = subprocess.run([engine, "image", "inspect", image], capture_output=True, timeout=120)
    if insp.returncode != 0:
        raise CouldNotLook(f"image not found: {image}")
    doc = json.loads(insp.stdout)[0]
    config = doc.get("Config") or {}
    for i, env in enumerate(config.get("Env") or []):
        name = env.split("=", 1)[0]
        for rule, _off in scan_bytes(env.encode("utf-8", "replace")):
            report.findings.append(Finding("config", rule, f"Env[{name}]"))
        if name.upper() in {"AWS_SECRET_ACCESS_KEY", "AWS_ACCESS_KEY_ID", "AWS_SESSION_TOKEN", "LUC_ANALYTICS_SECRET_KEY"} and "=" in env and env.split("=", 1)[1]:
            report.findings.append(Finding("config", "credential_env_baked", f"Env[{name}]"))
    for key, value in (config.get("Labels") or {}).items():
        for rule, _off in scan_bytes(f"{key}={value}".encode("utf-8", "replace")):
            report.findings.append(Finding("config", rule, f"Label[{key}]"))
    hist = subprocess.run([engine, "history", "--no-trunc", "--format", "{{.CreatedBy}}", image], capture_output=True, timeout=120)
    if hist.returncode != 0:
        raise CouldNotLook("image history unreadable")
    for i, line in enumerate(hist.stdout.splitlines()):
        for rule, _off in scan_bytes(line):
            report.findings.append(Finding("config", rule, f"History[{i}]"))
    return str(doc.get("Id", ""))


class CouldNotLook(RuntimeError):
    pass


def scan_image(engine: str, image: str, report: Report, *, all_content: bool = False) -> str:
    image_id = scan_image_config(engine, image, report)
    # a created (never started) container is only a handle for `export`; the command is a placeholder so an image
    # without CMD (FROM scratch) can be created too — nothing is executed
    create = subprocess.run([engine, "create", image, "/image-hygiene-noop"], capture_output=True, text=True, timeout=120)
    if create.returncode != 0:
        raise CouldNotLook("container create failed")
    cid = create.stdout.strip().splitlines()[-1]
    try:
        proc = subprocess.Popen([engine, "export", cid], stdout=subprocess.PIPE)
        assert proc.stdout is not None
        try:
            scan_tar_stream(proc.stdout, report, all_content=all_content)
        finally:
            proc.stdout.close()
            rc = proc.wait(timeout=600)
        if rc != 0:
            raise CouldNotLook(f"export failed rc={rc}")
    finally:
        # -v: the image declares VOLUME /data, so `create` made an anonymous volume; remove it with the container
        subprocess.run([engine, "rm", "-f", "-v", cid], capture_output=True, timeout=120)
    return image_id


def main(argv: Iterable[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("image", nargs="?", help="image reference (tag or id)")
    g.add_argument("--tar", help="scan an exported root-filesystem tar instead of an image")
    g.add_argument("--dir", help="scan a directory tree instead of an image")
    ap.add_argument("--engine", default=os.environ.get("IMAGE_ENGINE") or None, help="docker | podman (default: first that answers `info`)")
    ap.add_argument("--all-content", action="store_true", help="read EVERY file, vendor trees included (slow; vendor doc placeholders will be reported)")
    args = ap.parse_args(list(argv) if argv is not None else None)

    report = Report(findings=[])
    subject = ""
    try:
        if args.tar:
            subject = f"tar={args.tar}"
            with open(args.tar, "rb") as fh:
                scan_tar_stream(fh, report, all_content=args.all_content)
        elif args.dir:
            subject = f"dir={args.dir}"
            if not Path(args.dir).is_dir():
                raise CouldNotLook(f"not a directory: {args.dir}")
            scan_dir(Path(args.dir), report)
        else:
            engine = _engine(args.engine)
            if engine is None:
                raise CouldNotLook("no container engine answered `info` (docker / podman)")
            image_id = scan_image(engine, args.image, report, all_content=args.all_content)
            subject = f"image={args.image} id={image_id[:19]} engine={engine}"
    except (CouldNotLook, OSError, tarfile.TarError, subprocess.TimeoutExpired) as exc:
        print(f"image-hygiene: COULD NOT LOOK ({type(exc).__name__}: {exc}) — no verdict", file=sys.stderr)
        return 2

    if report.entries == 0:
        print(f"image-hygiene: COULD NOT LOOK ({subject}: zero entries read) — no verdict", file=sys.stderr)
        return 2
    for f in report.findings:
        print(f.line())
    verdict = "FAIL" if report.findings else "PASS"
    print(f"image-hygiene: {verdict} {subject} entries={report.entries} files_read={report.files_read} vendor_files={report.vendor_files} findings={len(report.findings)}")
    return 1 if report.findings else 0


if __name__ == "__main__":
    sys.exit(main())
