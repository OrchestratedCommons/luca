# SPDX-License-Identifier: Apache-2.0

"""The admission gate for concurrent analysis jobs.

The limit is a setting that can change while jobs run. A gate that swapped in a fresh semaphore on a change would
let the jobs still holding the old one run beside a full set of new ones; this gate keeps one running count and
only moves the limit, so a lowered limit drains first and a raised one admits waiting jobs at once.
"""

from __future__ import annotations

import threading


class JobGate:
    """Counts running jobs against a limit that may be changed at any time. Use it as a context manager."""

    def __init__(self, limit: int = 1) -> None:
        self._cond = threading.Condition()
        self._limit = max(1, int(limit))
        self._active = 0

    @property
    def limit(self) -> int:
        with self._cond:
            return self._limit

    @property
    def active(self) -> int:
        with self._cond:
            return self._active

    def set_limit(self, limit: int) -> None:
        with self._cond:
            self._limit = max(1, int(limit))
            self._cond.notify_all()

    def __enter__(self) -> "JobGate":
        with self._cond:
            while self._active >= self._limit:
                self._cond.wait()
            self._active += 1
        return self

    def __exit__(self, *exc_info) -> None:
        with self._cond:
            self._active -= 1
            self._cond.notify_all()
