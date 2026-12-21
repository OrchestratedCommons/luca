# SPDX-License-Identifier: Apache-2.0

"""One `serve` process per data directory.

The job store, the map-grid executor and the in-process locks assume exactly one server process works on a
data directory: a second one would split those locks, and its start-up sweep could delete the first one's
in-flight temporary files. `serve` therefore holds an exclusive lock on `<data dir>/.luc-serve.lock` (the data
directory is the folder of the display DB) for as long as it runs, and a second `serve` on the same data
directory stops at once with a clear message. The OS releases the lock when the process ends, however it ends.
"""

from __future__ import annotations

import os
from contextlib import contextmanager
from pathlib import Path

LOCK_FILE_NAME = ".luc-serve.lock"


class DataDirInUse(RuntimeError):
    """Raised when another process already serves the same data directory."""


def lock_path(cfg) -> Path:
    return Path(os.path.abspath(cfg.output.duckdb_path)).parent / LOCK_FILE_NAME


def _try_lock(fd: int) -> bool:
    try:
        import fcntl
    except ImportError:  # Windows
        import msvcrt

        try:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            return True
        except OSError:
            return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError:
        return False


@contextmanager
def data_dir_lock(cfg):
    """Hold the data-directory lock for the duration of the block; raise DataDirInUse if it is held."""
    path = lock_path(cfg)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(path), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        if not _try_lock(fd):
            raise DataDirInUse(
                f"Another luc-analytics server is already using the data directory {path.parent} "
                f"(lock file {path.name}). Stop it first, or point this one at a different data directory."
            )
        os.ftruncate(fd, 0)
        os.write(fd, f"{os.getpid()}\n".encode())
        yield path
    finally:
        os.close(fd)  # closing the descriptor releases the lock
