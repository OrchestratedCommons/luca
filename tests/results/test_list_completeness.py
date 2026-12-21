# SPDX-License-Identifier: Apache-2.0

import duckdb
import pytest

from app.results.integrity import (
    LIST_COMPLETE,
    LIST_INCOMPLETE,
    ListNotFound,
    counts_trustworthy,
    list_completeness,
    normalize_list_status,
)
from app.results.schema import init_db


def test_normalize_list_status_fail_closed():
    assert normalize_list_status("COMPLETE") == LIST_COMPLETE
    for value in (None, "", "INCOMPLETE", "complete", "Complete", "WEIRD"):
        assert normalize_list_status(value) == LIST_INCOMPLETE


def test_counts_trustworthy_cases():
    assert counts_trustworthy(LIST_COMPLETE, 5, 5) is True
    assert counts_trustworthy(LIST_INCOMPLETE, 3, 5) is True
    assert counts_trustworthy(LIST_INCOMPLETE, 0, 5) is True

    assert counts_trustworthy(LIST_INCOMPLETE, 5, 5) is False
    assert counts_trustworthy(LIST_INCOMPLETE, None, 5) is False
    assert counts_trustworthy(LIST_INCOMPLETE, 1, None) is False
    assert counts_trustworthy(LIST_INCOMPLETE, 1, 0) is False
    assert counts_trustworthy(LIST_INCOMPLETE, -1, 5) is False


def test_list_completeness_missing_list_raises(tmp_path):
    conn = duckdb.connect(str(tmp_path / "missing.duckdb"))
    init_db(conn)
    with pytest.raises(ListNotFound):
        list_completeness(conn, "no-such-list")
    conn.close()


def test_list_completeness_scrubs_untrustworthy_counts(tmp_path):
    conn = duckdb.connect(str(tmp_path / "scrub.duckdb"))
    init_db(conn)

    conn.execute(
        """
        INSERT INTO lists (
            list_id, name, location_count, analyses, status, computed, total
        ) VALUES ('contradiction', 'Contradiction', 1, ['post2020'], 'INCOMPLETE', 5, 5)
        """
    )
    conn.execute(
        """
        INSERT INTO lists (
            list_id, name, location_count, analyses, status, computed, total
        ) VALUES ('halted-zero', 'Halted Zero', 5, ['post2020'], 'INCOMPLETE', 0, 5)
        """
    )

    assert list_completeness(conn, "contradiction") == (LIST_INCOMPLETE, None, None)
    assert list_completeness(conn, "halted-zero") == (LIST_INCOMPLETE, 0, 5)

    conn.close()
