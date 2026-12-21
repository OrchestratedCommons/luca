# SPDX-License-Identifier: Apache-2.0

"""Unknown-key detection for the config document.

The settings models ignore keys they do not know, so a misspelt key would silently fall back to its default.
`unknown_key_paths` walks the merged config document against the model tree and returns the dotted path of every key
no model declares; `warn_unknown_keys` logs each one. Models that already refuse unknown keys
(`extra="forbid"`) are left to raise on their own.
"""
from __future__ import annotations

import logging
import types
import typing
from collections.abc import Mapping

from pydantic import BaseModel

_log = logging.getLogger(__name__)


def _sole_model_or_container(annotation: object) -> object:
    """Unwrap Annotated and Optional; return None for a union of several types (no single schema to walk)."""
    origin = typing.get_origin(annotation)
    if origin is typing.Annotated:
        return _sole_model_or_container(typing.get_args(annotation)[0])
    if origin in (typing.Union, types.UnionType):
        members = [a for a in typing.get_args(annotation) if a is not type(None)]
        return _sole_model_or_container(members[0]) if len(members) == 1 else None
    return annotation


def _walk(annotation: object, value: object, path: str) -> list[str]:
    annotation = _sole_model_or_container(annotation)
    origin = typing.get_origin(annotation)
    args = typing.get_args(annotation)
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        if annotation.model_config.get("extra") == "forbid" or not isinstance(value, Mapping):
            return []
        return unknown_key_paths(annotation, value, f"{path}.")
    if origin is dict and len(args) == 2 and isinstance(value, Mapping):
        return [p for k, v in value.items() for p in _walk(args[1], v, f"{path}.{k}")]
    if origin is list and len(args) == 1 and isinstance(value, list):
        return [p for i, v in enumerate(value) for p in _walk(args[0], v, f"{path}[{i}]")]
    return []


def unknown_key_paths(model: type[BaseModel], document: Mapping, prefix: str = "") -> list[str]:
    """Dotted paths of the keys in `document` that `model` (or a nested model) does not declare."""
    fields = model.model_fields
    found: list[str] = []
    for key, value in document.items():
        if key not in fields:
            found.append(f"{prefix}{key}")
            continue
        found.extend(_walk(fields[key].annotation, value, f"{prefix}{key}"))
    return found


def warn_unknown_keys(model: type[BaseModel], document: Mapping) -> list[str]:
    """Log one warning per unknown key (naming its dotted path) and return the paths."""
    paths = unknown_key_paths(model, document)
    for path in paths:
        _log.warning("config: unknown key %r is ignored; check the spelling against config.example.yaml", path)
    return paths
