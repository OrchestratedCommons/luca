# SPDX-License-Identifier: Apache-2.0

"""The one way the API process connects to a DuckDB file (the display DB and the jobs DB).

DuckDB keeps one database instance per file per process and refuses two things in the same process:
- a connection under a different configuration than the instance already open (`ConnectionException: ... different
  configuration than existing connections`) — request handlers that open the display DB read-only would clash with
  the viz-drain, the S3 meter and the commit paths, which open it read-write;
- a connection racing another thread's close of the last connection to the same file (`BinderException: Unique file
  handle conflict`: the instance is being torn down while the new connection attaches the file again), seen as
  intermittent errors on the jobs DB.

Both are avoided at the root: every connection this module hands out uses ONE configuration (read-write, the only
one the process needs), and every open and every close of a file is serialized under that file's process lock, so an
open never meets a half-closed instance. Read-only INTENT stays enforced in code: a `read_only=True` connection
refuses any statement that is not a read (`ReadOnlyIntentError`). When the last connection closes the instance closes
(checkpointed file on disk).

The bounded wait (`output.connect_retry_s`) stays as the safety net for a holder this module does not manage: a raw
connection in this process (a test), or ANOTHER process holding the file (`IOException: Could not set lock on file`).
Opening read-write means a reader in another process (a DuckDB shell or script on the live file) blocks every
connection of the API while it holds the file, not only its writes: such a reader should read a copy. Nothing in the
API process itself needs the wait."""

from __future__ import annotations

import os
import threading
import time

import duckdb

_CLASHES = ((duckdb.ConnectionException, "different configuration"),
            (duckdb.BinderException, "Unique file handle conflict"),
            (duckdb.IOException, "Could not set lock on file"))

# statement kinds a read-only-intent connection may run (duckdb.extract_statements(...).type): queries, EXPLAIN, and
# BEGIN/COMMIT/ROLLBACK of a read transaction - nothing else (PRAGMA / PREPARE / EXECUTE /
# CALL / SET can wrap or configure a write the kind does not show; no request handler needs them). `PRAGMA
# table_info(...)`, `DESCRIBE` and `SHOW` parse as SELECT and stay allowed.
_READ_KINDS = frozenset(getattr(duckdb.StatementType, k) for k in ("SELECT", "EXPLAIN", "TRANSACTION"))

_LOCKS: dict[str, threading.RLock] = {}
_LOCKS_GUARD = threading.Lock()


class ReadOnlyIntentError(duckdb.InvalidInputException):
    """A read-only-intent connection was asked to write."""


def is_config_clash(exc: BaseException) -> bool:
    """A holder transient: an unmanaged connection of this process, or another process, holds the same file."""
    return any(isinstance(exc, kind) and text in str(exc) for kind, text in _CLASHES)


def _lock_for(path: str) -> threading.RLock:
    key = os.path.realpath(path)
    with _LOCKS_GUARD:
        lock = _LOCKS.get(key)
        if lock is None:
            lock = _LOCKS[key] = threading.RLock()
        return lock


class Connection:
    """A DuckDB connection handed out by `connect`: every attribute is the underlying connection's, except that
    close() is serialized with every other open/close of the same file in this process, and a read-only-intent
    connection refuses statements that write and `append()`, also when chained (`execute` hands back this wrapper).
    This guards against a handler's accidental write; it is not a sandbox: a write made through a relation the
    connection returns (`sql(...).insert(...)`) is not re-checked. Only handlers that take the read-write dependency (`get_db_rw`: edits, renames, deletes) write."""

    __slots__ = ("_con", "_lock", "_read_only", "__weakref__")

    def __init__(self, con: duckdb.DuckDBPyConnection, lock: threading.RLock, read_only: bool):
        self._con = con
        self._lock = lock
        self._read_only = read_only

    @property
    def read_only(self) -> bool:
        return self._read_only

    def __getattr__(self, name):
        if name in Connection.__slots__:  # a half-built instance: never recurse into itself
            raise AttributeError(name)
        return getattr(self._con, name)

    def _check(self, query) -> None:
        if not self._read_only or not isinstance(query, str):
            return
        for stmt in duckdb.extract_statements(query):
            if stmt.type not in _READ_KINDS:
                raise ReadOnlyIntentError(f"read-only connection refused a {stmt.type.name} statement")

    def execute(self, query, *args, **kwargs):
        self._check(query)
        return self._chained(self._con.execute(query, *args, **kwargs))

    def executemany(self, query, *args, **kwargs):
        self._check(query)
        return self._chained(self._con.executemany(query, *args, **kwargs))

    def _chained(self, result):
        # DuckDB returns the connection itself for chaining (`.execute(...).fetchall()`): hand back this wrapper, so a
        # chained `.execute(...)` is checked too
        return self if result is self._con else result

    def sql(self, query, *args, **kwargs):
        self._check(query)
        return self._con.sql(query, *args, **kwargs)

    query = sql

    def append(self, *args, **kwargs):
        if self._read_only:  # the one direct table write of the connection API
            raise ReadOnlyIntentError("read-only connection refused append()")
        return self._con.append(*args, **kwargs)

    def cursor(self) -> "Connection":
        with self._lock:
            return Connection(self._con.cursor(), self._lock, self._read_only)

    def close(self) -> None:
        with self._lock:
            self._con.close()

    def __enter__(self) -> "Connection":
        return self

    def __exit__(self, *_exc) -> None:
        self.close()

    def __del__(self):
        # a connection dropped without close() still closes under the lock (never a teardown racing an open)
        try:
            self.close()
        except Exception:  # noqa: BLE001 - interpreter shutdown / already closed
            pass


def connect(path: str, *, read_only: bool = False, retry_s: float) -> Connection:
    """A connection to `path` under the process-wide configuration. `read_only` is the caller's intent (enforced
    on the statements it runs, and a missing file is not created); the file is opened read-write either way."""
    if read_only and not os.path.exists(path):
        raise duckdb.IOException(f'IO Error: Cannot open database "{path}" in read-only mode: database does not exist')
    lock = _lock_for(path)
    # the clock starts at the first clash: the uncontended path is exactly one duckdb.connect, nothing else
    deadline = None
    pause = 0.01
    while True:
        try:
            with lock:
                return Connection(duckdb.connect(path), lock, read_only)
        except (duckdb.ConnectionException, duckdb.BinderException, duckdb.IOException) as exc:
            if not is_config_clash(exc):
                raise
            now = time.monotonic()
            if deadline is None:
                deadline = now + max(0.0, retry_s)
            if now >= deadline:
                raise
            time.sleep(min(pause, deadline - now))
        pause = min(pause * 2, 0.1)
