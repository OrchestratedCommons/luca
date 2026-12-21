# SPDX-License-Identifier: Apache-2.0

"""The per-chunk lock registry holds an entry only while a publish or clear holds or awaits that chunk."""

from __future__ import annotations

import threading

import pytest

from app.core import vizgrid, vizgrid_publish

pytestmark = pytest.mark.register


def test_the_registry_does_not_grow_with_chunks_touched():
    before = len(vizgrid_publish._chunk_locks)
    for r in range(50):
        with vizgrid_publish._chunk_lock_for("L", "E", 1, r, 0):
            assert len(vizgrid_publish._chunk_locks) == before + 1
    assert len(vizgrid_publish._chunk_locks) == before


def test_the_same_chunk_is_still_mutually_exclusive_and_cleaned_after_a_failure():
    inside, order = threading.Event(), []

    def holder():
        with vizgrid_publish._chunk_lock_for("L", "E", 2, 1, 1):
            inside.set()
            order.append("first-in")
            release.wait(5)
            order.append("first-out")

    release = threading.Event()
    first = threading.Thread(target=holder)
    first.start()
    assert inside.wait(5)

    def waiter():
        with vizgrid_publish._chunk_lock_for("L", "E", 2, 1, 1):
            order.append("second-in")

    second = threading.Thread(target=waiter)
    second.start()
    second.join(0.3)
    assert second.is_alive() and ("L", "E", 2, 1, 1) in vizgrid_publish._chunk_locks  # waiting keeps the entry
    release.set()
    first.join(5)
    second.join(5)
    assert order == ["first-in", "first-out", "second-in"]
    assert ("L", "E", 2, 1, 1) not in vizgrid_publish._chunk_locks

    with pytest.raises(RuntimeError):
        with vizgrid_publish._chunk_lock_for("L", "E", 3, 0, 0):
            raise RuntimeError("publish failed")
    assert ("L", "E", 3, 0, 0) not in vizgrid_publish._chunk_locks


def test_the_facade_still_exposes_the_registry_and_the_lock_factory():
    assert vizgrid._chunk_locks is vizgrid_publish._chunk_locks
    assert vizgrid._chunk_lock_for is vizgrid_publish._chunk_lock_for
