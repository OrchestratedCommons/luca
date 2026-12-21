# SPDX-License-Identifier: Apache-2.0

"""The cold-cache config read is ONE load, shared by every concurrent caller.

`app.api.deps.get_config` is the one cached config accessor, and every route reaches it from a request thread.
`functools.lru_cache` does not stop two threads from both MISSING and both running `load_config`: on a cold cache
(the start of every test, a deploy, and every `cache_clear()` the settings PUT makes) N concurrent requests ran N
concurrent config loads. Each load reads and validates YAML, resolves the memory cap and validates the runtime
overlay, so a transient failure inside one of those loads was multiplied by the number of concurrent readers, and
each reader answered 500 on its own.

The tests here pin the invariant: one load per cold cache, the SAME config object for every caller, and a load
failure shared instead of repeated. The control proves the cache is still invalidated by `cache_clear()`.
"""

from __future__ import annotations

import threading
import time

import pytest

pytestmark = pytest.mark.register

THREADS = 8
LOAD_S = 0.2  # long enough that every thread is inside the load if they are not serialized


def _burst(monkeypatch, *, failing: bool = False) -> tuple[list, list[list]]:
    """N threads read `deps.get_config` at the same moment on a cold cache; returns (results, call log)."""
    from app.api import deps
    import app.config as config_module

    calls: list[float] = []
    real_load_config = config_module.load_config

    def counting_load_config(*args, **kwargs):
        calls.append(time.monotonic())
        time.sleep(LOAD_S)   # widen the window: unserialized callers overlap here
        if failing:
            raise RuntimeError("config load failed (this test)")
        return real_load_config(*args, **kwargs)

    monkeypatch.setattr(deps, "load_config", counting_load_config)
    deps.get_config.cache_clear()   # cold cache, the shape of a process start

    results: list = []
    errors: list = []
    barrier = threading.Barrier(THREADS)

    def reader() -> None:
        barrier.wait()
        try:
            results.append(deps.get_config())
        except Exception as exc:  # noqa: BLE001 - every failure is the finding
            errors.append(exc)

    threads = [threading.Thread(target=reader) for _ in range(THREADS)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return results, errors, calls


def test_concurrent_cold_cache_reads_run_one_config_load(monkeypatch):
    """N concurrent readers of a cold cache run `load_config` ONCE and all receive that one config."""
    results, errors, calls = _burst(monkeypatch)

    assert not errors, [f"{type(e).__name__}: {e}" for e in errors[:3]]
    assert len(results) == THREADS
    assert len(calls) == 1, f"load_config ran {len(calls)} times for one cold cache ({THREADS} readers)"
    assert len({id(cfg) for cfg in results}) == 1, "concurrent readers received different config objects"


def test_a_failing_cold_load_is_shared_not_repeated(monkeypatch):
    """A load that fails on a cold cache is attempted once: every reader sees the SAME failure, never its own."""
    results, errors, calls = _burst(monkeypatch, failing=True)

    assert not results
    assert len(errors) == THREADS, [f"{type(e).__name__}: {e}" for e in errors[:3]]
    assert len(calls) == 1, f"a failing load ran {len(calls)} times for one cold cache ({THREADS} readers)"
    assert len({id(exc) for exc in errors}) == 1, "readers received different exception objects"


def test_control_cache_clear_makes_the_next_read_load_again(monkeypatch):
    """Control: single-flight never pins a stale config -- `cache_clear()` (the settings PUT idiom) reloads."""
    from app.api import deps
    import app.config as config_module

    calls: list[float] = []
    real_load_config = config_module.load_config

    def counting_load_config(*args, **kwargs):
        calls.append(time.monotonic())
        return real_load_config(*args, **kwargs)

    monkeypatch.setattr(deps, "load_config", counting_load_config)
    deps.get_config.cache_clear()

    first = deps.get_config()
    assert deps.get_config() is first, "the warm cache must answer without a second load"
    assert len(calls) == 1, calls

    deps.get_config.cache_clear()
    second = deps.get_config()
    assert len(calls) == 2, f"cache_clear() did not invalidate the cache: {len(calls)} loads"
    assert second is not first, "cache_clear() served the value it was meant to drop"
