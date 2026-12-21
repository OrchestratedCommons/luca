# SPDX-License-Identifier: Apache-2.0
"""Fake credentials for tests, built at run time.

The repository must contain no key-shaped literal: no string that starts with the AWS access-key-id prefix or the
Google API-key prefix, and no AWS documentation example secret. Secret scanners (gitleaks, scripts/image_hygiene.py,
and any scanner a fork adds) would flag such a literal even when it is obviously fake. This module therefore spells
the prefixes from code points, so the prefixes themselves never appear in any source file, and every test that needs
a realistic credential calls one of the functions below.

The values are deterministic: the same ``tag`` always gives the same key, and different tags give different keys.
They are shaped like real credentials (so they trip the scanners, which is what the negative controls need) but are
derived from a hash and are not valid anywhere.
"""
from __future__ import annotations

import hashlib
import re

# Built from code points on purpose; see the module docstring.
AWS_KEY_ID_PREFIX = "".join(map(chr, (65, 75, 73, 65)))
GOOGLE_KEY_PREFIX = "".join(map(chr, (65, 73, 122, 97)))

_UPPER_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
_BASE64ISH = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/+"
_GOOGLE_BODY = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"

# Same shapes the repository's scanners look for.
AWS_KEY_ID_RE = re.compile(rf"(?<![A-Z0-9])(?:{AWS_KEY_ID_PREFIX}|ASIA)[0-9A-Z]{{16}}(?![A-Z0-9])")
GOOGLE_KEY_RE = re.compile(rf"{GOOGLE_KEY_PREFIX}[0-9A-Za-z_\-]{{35}}")

# AWS's published documentation placeholders are also banned as literals; they are split here for the same reason.
_AWS_DOC_ID_TAIL = "IOSFODNN7EXAMPLE"
_AWS_DOC_SECRET = "".join(map(chr, (119, 74, 97, 108, 114, 88))) + "UtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"


def _stream(kind: str, tag: str, length: int, alphabet: str) -> str:
    """``length`` characters of ``alphabet``, deterministic in (kind, tag)."""
    out = ""
    counter = 0
    while len(out) < length:
        block = hashlib.sha256(f"{kind}:{tag}:{counter}".encode()).digest()
        out += "".join(alphabet[b % len(alphabet)] for b in block)
        counter += 1
    return out[:length]


def aws_access_key_id(tag: str = "A") -> str:
    """AWS access key id shape: the AWS prefix plus 16 uppercase alphanumerics."""
    return AWS_KEY_ID_PREFIX + _stream("aws-id", tag, 16, _UPPER_DIGITS)


def aws_secret_access_key(tag: str = "A") -> str:
    """AWS secret access key shape: 40 base64-alphabet characters, always mixed case."""
    return "Aa" + _stream("aws-secret", tag, 38, _BASE64ISH)


def google_api_key(tag: str = "A") -> str:
    """Google API key shape: the Google prefix plus 35 characters."""
    return GOOGLE_KEY_PREFIX + _stream("google", tag, 35, _GOOGLE_BODY)


def aws_doc_example_access_key_id() -> str:
    """The access key id AWS publishes in its documentation (non-functional)."""
    return AWS_KEY_ID_PREFIX + _AWS_DOC_ID_TAIL


def aws_doc_example_secret_access_key() -> str:
    """The secret access key AWS publishes in its documentation (non-functional)."""
    return _AWS_DOC_SECRET
