# SPDX-License-Identifier: Apache-2.0

"""Changing the concurrent-job limit while jobs run never admits more than the limit in force."""

from __future__ import annotations

import threading

import pytest

from app.ingest import contract

pytestmark = pytest.mark.register


@pytest.fixture(autouse=True)
def _fresh_gate():
    contract.reset_async_state()
    yield
    contract.reset_async_state()


def _enter_in_thread(size: int, entered: threading.Event, leave: threading.Event) -> threading.Thread:
    def run():
        with contract._job_semaphore(size):
            entered.set()
            leave.wait(5)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread


def test_a_changed_limit_does_not_admit_a_job_beside_a_full_old_set():
    first_in, first_leave = threading.Event(), threading.Event()
    holder = _enter_in_thread(1, first_in, first_leave)
    assert first_in.wait(5)

    # the limit setting changes while that job runs: the next job asks for 2 and the running one still counts
    second_in, second_leave = threading.Event(), threading.Event()
    third_in, third_leave = threading.Event(), threading.Event()
    second = _enter_in_thread(2, second_in, second_leave)
    assert second_in.wait(5)  # 1 running + 1 = the new limit
    third = _enter_in_thread(2, third_in, third_leave)
    assert not third_in.wait(0.3)  # the old holder is counted, so a third is held back

    first_leave.set()
    assert third_in.wait(5)
    second_leave.set()
    third_leave.set()
    for thread in (holder, second, third):
        thread.join(5)
    assert contract._JOB_GATE.active == 0


def test_a_lowered_limit_drains_before_it_admits_again():
    ins = [threading.Event() for _ in range(3)]
    leaves = [threading.Event() for _ in range(3)]
    threads = [_enter_in_thread(2, ins[0], leaves[0]), _enter_in_thread(2, ins[1], leaves[1])]
    assert ins[0].wait(5) and ins[1].wait(5)
    threads.append(_enter_in_thread(1, ins[2], leaves[2]))  # limit lowered to 1 with two running
    assert not ins[2].wait(0.3)
    leaves[0].set()
    assert not ins[2].wait(0.3)  # one still running at limit 1
    leaves[1].set()
    assert ins[2].wait(5)
    leaves[2].set()
    for thread in threads:
        thread.join(5)
    assert contract._JOB_GATE.active == 0
