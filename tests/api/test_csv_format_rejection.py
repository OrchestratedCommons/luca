# SPDX-License-Identifier: Apache-2.0
"""The 400 for an unknown `csv_format` does not echo the rejected value.

The token arrives from a query string, so it is untrusted text: reflecting it into a response body is the caller's
own input coming back, and the caller already knows what it sent. The message names only the accepted values.

Original to LUC Analytics.
"""
from __future__ import annotations

import pytest

from app.results import csv_format

pytestmark = pytest.mark.register

REJECTED = "tsv-9f3a-please-echo-me"


def test_the_refusal_names_the_accepted_values_and_not_the_rejected_one():
    with pytest.raises(ValueError) as exc:
        csv_format.parse_dialect(REJECTED)
    message = str(exc.value)
    assert REJECTED not in message, message
    assert "comma" in message and "semicolon" in message, message


def test_an_export_route_answers_400_without_echoing_the_token(client):
    res = client.get("/api/lists/demo-001/export", params={"analysis": "post2020", "csv_format": REJECTED})
    assert res.status_code == 400, res.text
    assert REJECTED not in res.text, res.text
    assert "comma" in res.text and "semicolon" in res.text, res.text


def test_an_absent_or_empty_token_is_still_the_default_dialect():
    """NEGATIVE CONTROL: the refusal above must not have narrowed the accepted tokens."""
    assert csv_format.parse_dialect(None) is csv_format.COMMA
    assert csv_format.parse_dialect("") is csv_format.COMMA
    assert csv_format.parse_dialect("semicolon") is csv_format.SEMICOLON
