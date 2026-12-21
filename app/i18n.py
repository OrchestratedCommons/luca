# SPDX-License-Identifier: Apache-2.0

"""The server's user-facing text in the five UI languages: one catalog, one negotiator.

The text lives in app/locales/<lang>.json (nested JSON, the same keys in every language, Python
`str.format` placeholders such as {year} kept identical). English is the source; a key missing from a
language falls back to English. Only the app name ("LUC Analytics") and third-party product names stay
untranslated.

The language of a request, first match wins: the `lang` query parameter, the `luc_lang` cookie (the web
client sets it), the Accept-Language header (q-values honoured, region tags reduced: pt-BR -> pt,
es-419 -> es), else English. An unknown value falls through to the next source, never an error.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

SUPPORTED: tuple[str, ...] = ("en", "es", "fr", "id", "pt")
DEFAULT = "en"
COOKIE = "luc_lang"
QUERY = "lang"

_LOCALES_DIR = Path(__file__).resolve().parent / "locales"


def _base(tag: str | None) -> str | None:
    """The supported language a tag names ('pt-BR' -> 'pt', 'es_419' -> 'es'), else None."""
    if not isinstance(tag, str):
        return None
    base = tag.strip().replace("_", "-").split("-")[0].lower()
    return base if base in SUPPORTED else None


def _from_accept_language(header: str | None) -> str | None:
    """The best supported language of an Accept-Language header (highest q first, header order on ties)."""
    if not header:
        return None
    ranked: list[tuple[float, int, str]] = []
    for index, part in enumerate(header.split(",")):
        tag, _, params = part.strip().partition(";")
        q = 1.0
        for param in params.split(";"):
            name, _, value = param.strip().partition("=")
            if name.strip().lower() == "q":
                try:
                    q = float(value)
                except ValueError:
                    q = 0.0
        lang = _base(tag)
        if lang and q > 0:
            ranked.append((-q, index, lang))
    return min(ranked)[2] if ranked else None


def resolve_language(explicit: str | None = None, cookie: str | None = None, accept_language: str | None = None) -> str:
    """The language to answer in: explicit `lang`, then the `luc_lang` cookie, then Accept-Language, else 'en'."""
    return _base(explicit) or _base(cookie) or _from_accept_language(accept_language) or DEFAULT


@lru_cache(maxsize=None)
def catalog(lang: str) -> dict:
    """The nested catalog of one language (an empty dict for an unsupported one)."""
    if lang not in SUPPORTED:
        return {}
    return json.loads((_LOCALES_DIR / f"{lang}.json").read_text(encoding="utf-8"))


def is_machine_translated(lang: str) -> bool:
    """True when the catalog of `lang` is marked as machine-translated (`_meta.mt` is true)."""
    return catalog(lang).get("_meta", {}).get("mt") is True


def _lookup(tree: dict, key: str) -> str | None:
    node: object = tree
    for part in key.split("."):
        if not isinstance(node, dict) or part not in node:
            return None
        node = node[part]
    return node if isinstance(node, str) else None


def t(lang: str, key: str, **kw) -> str:
    """The text of `key` in `lang` (English when that language lacks it), formatted with `kw`.

    A key absent from English too is a programming error and raises KeyError."""
    text = _lookup(catalog(lang), key) if lang != DEFAULT else None
    if text is None:
        text = _lookup(catalog(DEFAULT), key)
    if text is None:
        raise KeyError(key)
    return text.format(**kw) if kw else text
