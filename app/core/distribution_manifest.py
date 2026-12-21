# SPDX-License-Identifier: Apache-2.0

"""Distribution manifest validation and loading.

Owns the UMH-* hardening rule table, manifest schema validation, bounded
manifest reads and redirect policy. ``distribution.py`` re-exports these names.
"""

from __future__ import annotations

import json
import urllib.parse
import urllib.request
from pathlib import Path, PurePosixPath

from app.config import DistributionConfig
from app.core.datasets import _DATASET_KEYS

DISTRIBUTION_SCHEMA_VERSION = 1

_ALLOWED_COMPRESSION = frozenset({"tar", "tar.zst"})

_ALLOWED_ARTIFACT_SCHEMES = frozenset({"http", "https", "file"})

_MARKER_SUFFIX = ".sha256"

_DEFAULT_DISTRIBUTION_CFG = DistributionConfig()

_UNTRUSTED_MANIFEST_RULES = {
    "UMH-001": "Manifest source payload is byte-capped.",
    "UMH-002": "Manifest redirect scheme downgrades/escapes are rejected.",
    "UMH-003": "Manifest datasets[] count is bounded.",
    "UMH-004": "Manifest subset[] count/type/uniqueness is validated.",
    "UMH-005": "Artifact URL scheme + length constraints are enforced.",
    "UMH-006": "target_subpath length/safety constraints are enforced.",
    "UMH-007": "size_bytes typing and max bound are enforced.",
    "UMH-008": "extracted_size_bytes typing and max bound are enforced.",
    "UMH-009": "Artifact redirects obey the same strict scheme policy.",
    "UMH-010": "Artifact stream reads are capped before digest completion.",
    "UMH-011": "Unsafe archive member paths/types are rejected.",
    "UMH-012": "Archive member count is capped.",
    "UMH-013": "Archive member file size is capped.",
    "UMH-014": "Cumulative extracted payload is capped (hard cap + declared size tolerance cap).",
    "UMH-015": "Duplicate archive member paths are rejected.",
    "UMH-016": "Build-stage artifact path writes stay under stage_root.",
    "UMH-017": "Hydrate target store writes stay under datasets.root.",
    "UMH-018": "Extracted archive materializes exactly one top-level store directory.",
    "UMH-019": "Declared extracted/download expansion ratio is bounded.",
}


def _contract_msg(rule_id: str, detail: str) -> str:
    clause = _UNTRUSTED_MANIFEST_RULES.get(rule_id, "unspecified hardening rule")
    return f"[{rule_id}] {detail} (contract: {clause})"


def contract_value_error(rule_id: str, detail: str) -> ValueError:
    return ValueError(_contract_msg(rule_id, detail))


_contract_value_error = contract_value_error


def contract_runtime_error(rule_id: str, detail: str) -> RuntimeError:
    return RuntimeError(_contract_msg(rule_id, detail))


_contract_runtime_error = contract_runtime_error


def _artifact_url_scheme(url: str) -> str:
    return urllib.parse.urlsplit(url).scheme


def validate_artifact_url(url: str) -> str:
    if not isinstance(url, str) or not url.strip():
        raise contract_value_error("UMH-005", "distribution url must be a non-empty string")
    scheme = _artifact_url_scheme(url)
    if scheme not in _ALLOWED_ARTIFACT_SCHEMES:
        raise contract_value_error(
            "UMH-005",
            f"unsupported distribution url scheme: {url!r} "
            f"(allowed: {sorted(_ALLOWED_ARTIFACT_SCHEMES)})",
        )
    return scheme


_validate_artifact_url = validate_artifact_url


def validate_target_subpath(
    subpath: str,
    *,
    context_rule: str,
    max_len: int | None = None,
    runtime: bool = False,
) -> tuple[str, ...]:
    fail = contract_runtime_error if runtime else contract_value_error

    if not isinstance(subpath, str):
        raise fail(context_rule, "distribution target_subpath must be a string")
    if not subpath or subpath in {".", "/", "\\"}:
        raise fail(
            context_rule,
            f"distribution target_subpath must be a non-empty relative subpath, got {subpath!r}",
        )
    if max_len is not None and len(subpath) > max_len:
        raise fail(
            context_rule,
            "distribution target_subpath exceeds configured max_target_subpath_length: "
            f"{len(subpath)} > {max_len}",
        )

    posix = PurePosixPath(subpath)
    if posix.is_absolute() or Path(subpath).is_absolute() or subpath.startswith(("/", "\\")):
        raise fail(
            context_rule,
            f"distribution target_subpath must be relative (not absolute): {subpath!r}",
        )

    parts = posix.parts
    if not parts or any(p in ("", ".") for p in parts):
        raise fail(
            context_rule,
            f"distribution target_subpath must be a non-empty relative subpath, got {subpath!r}",
        )

    if ".." in parts or ".." in Path(subpath).parts:
        raise fail(
            context_rule,
            f"distribution target_subpath must not contain parent escape '..': {subpath!r}",
        )

    return parts


_validate_target_subpath = validate_target_subpath


def _validate_manifest(
    doc: dict,
    *,
    max_datasets: int = _DEFAULT_DISTRIBUTION_CFG.manifest_max_datasets,
    max_subset_entries: int = _DEFAULT_DISTRIBUTION_CFG.manifest_max_subset_entries,
    max_url_length: int = _DEFAULT_DISTRIBUTION_CFG.max_url_length,
    max_target_subpath_length: int = _DEFAULT_DISTRIBUTION_CFG.max_target_subpath_length,
    max_artifact_bytes: int = _DEFAULT_DISTRIBUTION_CFG.artifact_max_bytes,
    max_extracted_bytes: int = _DEFAULT_DISTRIBUTION_CFG.extracted_max_bytes,
    max_compression_ratio: float = _DEFAULT_DISTRIBUTION_CFG.max_compression_ratio,
) -> None:
    if not isinstance(doc, dict):
        raise ValueError("distribution document must be a JSON object")

    if doc.get("schema_version") != DISTRIBUTION_SCHEMA_VERSION:
        raise ValueError(
            f"distribution schema_version {doc.get('schema_version')!r} != "
            f"supported {DISTRIBUTION_SCHEMA_VERSION}"
        )

    for key in ("collection", "scope", "subset", "datasets", "declared_constants"):
        if key not in doc:
            raise ValueError(f"distribution missing key: {key!r}")

    if not isinstance(doc["collection"], str) or not doc["collection"].strip():
        raise ValueError("distribution collection must be a non-empty string")
    if not isinstance(doc["scope"], str) or not doc["scope"].strip():
        raise ValueError("distribution scope must be a non-empty string")

    if not isinstance(doc["declared_constants"], dict):
        raise ValueError("distribution declared_constants must be a dict")

    datasets = doc["datasets"]
    if not isinstance(datasets, list):
        raise ValueError("distribution datasets must be a list")
    if not datasets:
        raise ValueError("distribution datasets[] is empty")
    if len(datasets) > max_datasets:
        raise contract_value_error(
            "UMH-003",
            "distribution datasets[] exceeds configured manifest_max_datasets: "
            f"{len(datasets)} > {max_datasets}",
        )

    names: list[str] = []
    targets: list[tuple[str, ...]] = []

    for entry in datasets:
        if not isinstance(entry, dict):
            raise contract_value_error("UMH-003", "distribution dataset entry must be an object")

        for field in (
            "logical_name",
            "url",
            "compression",
            "sha256",
            "size_bytes",
            "extracted_size_bytes",
            "target_subpath",
            "declared_constants",
        ):
            if field not in entry:
                raise ValueError(f"distribution dataset missing required field: {field!r}")

        logical = entry["logical_name"]
        if logical not in _DATASET_KEYS:
            raise ValueError(
                f"distribution logical_name not a known dataset key: {logical!r} "
                f"(expected one of {sorted(_DATASET_KEYS)})"
            )

        url = entry["url"]
        if not isinstance(url, str):
            raise contract_value_error("UMH-005", "distribution url must be a non-empty string")
        if len(url) > max_url_length:
            raise contract_value_error(
                "UMH-005",
                "distribution url exceeds configured max_url_length: "
                f"{len(url)} > {max_url_length}",
            )
        validate_artifact_url(url)

        if entry["compression"] not in _ALLOWED_COMPRESSION:
            raise ValueError(
                f"unsupported compression {entry['compression']!r} "
                f"(allowed: {sorted(_ALLOWED_COMPRESSION)})"
            )

        sha = entry["sha256"]
        if not isinstance(sha, str) or len(sha) != 64 or any(c not in "0123456789abcdef" for c in sha):
            raise ValueError(f"distribution sha256 must be 64 lowercase hex, got {sha!r}")

        size_bytes = entry["size_bytes"]
        if not (isinstance(size_bytes, int) and not isinstance(size_bytes, bool) and size_bytes > 0):
            raise contract_value_error("UMH-007", "distribution size_bytes must be a positive int")
        if size_bytes > max_artifact_bytes:
            raise contract_value_error(
                "UMH-007",
                "distribution size_bytes exceeds configured artifact_max_bytes: "
                f"{size_bytes} > {max_artifact_bytes}",
            )

        extracted_size_bytes = entry["extracted_size_bytes"]
        if not (
            isinstance(extracted_size_bytes, int)
            and not isinstance(extracted_size_bytes, bool)
            and extracted_size_bytes > 0
        ):
            raise contract_value_error(
                "UMH-008",
                "distribution extracted_size_bytes must be a positive int",
            )
        if extracted_size_bytes > max_extracted_bytes:
            raise contract_value_error(
                "UMH-008",
                "distribution extracted_size_bytes exceeds configured extracted_max_bytes: "
                f"{extracted_size_bytes} > {max_extracted_bytes}",
            )
        ratio = extracted_size_bytes / size_bytes
        if ratio > max_compression_ratio:
            raise contract_value_error(
                "UMH-019",
                "distribution extracted_size_bytes expansion ratio exceeds configured "
                "max_compression_ratio: "
                f"{ratio:.3f} > {max_compression_ratio} "
                f"(extracted={extracted_size_bytes}, compressed={size_bytes})",
            )

        if not isinstance(entry["declared_constants"], dict):
            raise ValueError("distribution dataset declared_constants must be a dict")

        sub = entry["target_subpath"]
        parts = validate_target_subpath(
            sub,
            context_rule="UMH-006",
            max_len=max_target_subpath_length,
        )
        # Reject ANY path component ending with the reserved marker suffix,
        # not just the final one. A component like "a.sha256" collides with the
        # atomic-publish .sha256 marker path for a sibling store "a".
        if any(part.endswith(_MARKER_SUFFIX) for part in parts):
            raise contract_value_error(
                "UMH-006",
                "distribution target_subpath must not contain a path component ending with "
                f"reserved marker suffix {_MARKER_SUFFIX!r}: {sub!r}",
            )

        names.append(logical)
        targets.append(parts)

    counts: dict[str, int] = {}
    for name in names:
        counts[name] = counts.get(name, 0) + 1
    dup_names = sorted([name for name, count in counts.items() if count > 1])
    if dup_names:
        raise ValueError(f"distribution datasets[] has duplicate logical_name(s): {dup_names}")

    seen_targets: set[tuple[str, ...]] = set()
    for parts in targets:
        if parts in seen_targets:
            raise ValueError(
                f"distribution datasets[] has duplicate target_subpath: {'/'.join(parts)!r}"
            )
        seen_targets.add(parts)

    archive_relpaths = [f"{entry['target_subpath']}.{entry['compression']}" for entry in datasets]
    if len(set(archive_relpaths)) != len(archive_relpaths):
        raise ValueError(
            "distribution datasets[] has duplicate archive output path(s): "
            f"{sorted(archive_relpaths)}"
        )

    for a in targets:
        for b in targets:
            if a != b and b[: len(a)] == a:
                raise ValueError(
                    f"distribution target_subpaths must not nest: {'/'.join(a)!r} is an ancestor of {'/'.join(b)!r}"
                )

    subset = doc["subset"]
    if not isinstance(subset, list):
        raise contract_value_error("UMH-004", "distribution subset must be a list")
    if not subset:
        raise contract_value_error("UMH-004", "distribution subset is empty")
    if len(subset) > max_subset_entries:
        raise contract_value_error(
            "UMH-004",
            "distribution subset exceeds configured manifest_max_subset_entries: "
            f"{len(subset)} > {max_subset_entries}",
        )

    for name in subset:
        if not isinstance(name, str) or not name.strip():
            raise contract_value_error("UMH-004", "distribution subset entries must be non-empty strings")

    if len(set(subset)) != len(subset):
        raise contract_value_error("UMH-004", "distribution subset has duplicate logical_name entries")

    known = set(names)
    missing = [name for name in subset if name not in known]
    if missing:
        raise ValueError(f"distribution subset names not in datasets[]: {sorted(missing)}")


def enforce_redirect_policy(requested_url: str, resolved_url: str, *, context: str) -> str:
    requested_scheme = _artifact_url_scheme(requested_url)
    resolved_scheme = validate_artifact_url(resolved_url)

    if requested_scheme == "https" and resolved_scheme != "https":
        raise contract_value_error(
            "UMH-002" if context == "distribution source" else "UMH-009",
            f"{context} redirect policy rejected scheme downgrade: "
            f"requested={requested_url!r} resolved={resolved_url!r}",
        )
    if requested_scheme == "http" and resolved_scheme not in ("http", "https"):
        raise contract_value_error(
            "UMH-002" if context == "distribution source" else "UMH-009",
            f"{context} redirect policy rejected non-http(s) redirect: "
            f"requested={requested_url!r} resolved={resolved_url!r}",
        )
    if requested_scheme == "file" and resolved_scheme != "file":
        raise contract_value_error(
            "UMH-002" if context == "distribution source" else "UMH-009",
            f"{context} redirect policy rejected non-file redirect: "
            f"requested={requested_url!r} resolved={resolved_url!r}",
        )

    return resolved_scheme


_enforce_redirect_policy = enforce_redirect_policy


def _read_bytes_with_cap(stream, *, max_bytes: int, label: str) -> bytes:
    chunks: list[bytes] = []
    total = 0
    chunk_size = 64 * 1024
    while True:
        part = stream.read(chunk_size)
        if not part:
            break
        chunks.append(part)
        total += len(part)
        if total > max_bytes:
            raise contract_value_error(
                "UMH-001",
                f"distribution source exceeds configured manifest_max_bytes "
                f"({max_bytes} bytes): {label}",
            )
    return b"".join(chunks)


def _read_local_json_with_cap(path: Path, *, max_bytes: int) -> dict:
    with open(path, "rb") as handle:
        payload = _read_bytes_with_cap(handle, max_bytes=max_bytes, label=str(path))
    return json.loads(payload.decode("utf-8"))


def _load_json_from_source(
    source: str | Path,
    *,
    timeout_s: int,
    max_bytes: int,
) -> dict:
    if isinstance(source, Path):
        return _read_local_json_with_cap(source, max_bytes=max_bytes)

    raw = str(source)
    parsed = urllib.parse.urlsplit(raw)
    if parsed.scheme in ("http", "https"):
        with urllib.request.urlopen(raw, timeout=timeout_s) as response:
            resolved_url = response.geturl() if hasattr(response, "geturl") else raw
            enforce_redirect_policy(raw, resolved_url, context="distribution source")
            payload = _read_bytes_with_cap(response, max_bytes=max_bytes, label=raw)
            return json.loads(payload.decode("utf-8"))
    if parsed.scheme == "file":
        local_path = Path(urllib.request.url2pathname(parsed.path))
        return _read_local_json_with_cap(local_path, max_bytes=max_bytes)
    if parsed.scheme:
        raise ValueError(f"unsupported distribution source scheme: {raw!r}")
    return _read_local_json_with_cap(Path(raw), max_bytes=max_bytes)


def load_distribution(
    source: str | Path,
    *,
    timeout_s: int = _DEFAULT_DISTRIBUTION_CFG.manifest_load_timeout_s,
    max_bytes: int = _DEFAULT_DISTRIBUTION_CFG.manifest_max_bytes,
    max_datasets: int = _DEFAULT_DISTRIBUTION_CFG.manifest_max_datasets,
    max_subset_entries: int = _DEFAULT_DISTRIBUTION_CFG.manifest_max_subset_entries,
    max_url_length: int = _DEFAULT_DISTRIBUTION_CFG.max_url_length,
    max_target_subpath_length: int = _DEFAULT_DISTRIBUTION_CFG.max_target_subpath_length,
    max_artifact_bytes: int = _DEFAULT_DISTRIBUTION_CFG.artifact_max_bytes,
    max_extracted_bytes: int = _DEFAULT_DISTRIBUTION_CFG.extracted_max_bytes,
    max_compression_ratio: float = _DEFAULT_DISTRIBUTION_CFG.max_compression_ratio,
) -> dict:
    doc = _load_json_from_source(source, timeout_s=timeout_s, max_bytes=max_bytes)
    _validate_manifest(
        doc,
        max_datasets=max_datasets,
        max_subset_entries=max_subset_entries,
        max_url_length=max_url_length,
        max_target_subpath_length=max_target_subpath_length,
        max_artifact_bytes=max_artifact_bytes,
        max_extracted_bytes=max_extracted_bytes,
        max_compression_ratio=max_compression_ratio,
    )
    return doc
