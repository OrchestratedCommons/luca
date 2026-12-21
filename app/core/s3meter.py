# SPDX-License-Identifier: Apache-2.0

"""What a run reads from S3: requests (by operation) and bytes received, per run and per dataset.

The measurement lets a deployer calibrate the cost of an analysis that reads WRI's requester-pays bucket. Every S3 read path a run uses (engine, hydrate, tier/viz precompute) opens its store through
`sourceconfig.open_zarr_call_args`; the store's s3fs client is where the requests are made. So:

- `metering(list_id, phase)` opens a meter for the current context (a contextvar, so it follows the caller into the
  zarr/fsspec IO loop through `run_coroutine_threadsafe`), and `dataset(cfg_key)` names the dataset being opened.
- `metered_open_kwargs` forces a FRESH s3fs instance while a meter is active (`skip_instance_cache`): fsspec caches
  instances by (options, thread), and a cached instance built for another job would count into that job's meter.
- `install()` wraps `S3FileSystem.__init__` to bind the instance to the meter + dataset in force AT CONSTRUCTION, and
  `set_session` to register one botocore `after-call.s3` handler on that instance's client. Every later request on that
  client, from whatever thread (the IO loop, a dask worker), is counted into the bound meter and nothing else: two
  concurrent jobs never share an instance, so they never cross-count.

Counted per API call: the operation (GetObject -> GET, HeadObject/HeadBucket -> HEAD, List* -> LIST, anything else ->
OTHER) and the response Content-Length (0 for HEAD, which carries no body). Retries inside one API call are not
counted separately; error responses (e.g. 404 for an absent chunk) are counted, as S3 bills them.
Nothing is sent anywhere: this only observes requests the run already makes.
"""

from __future__ import annotations

import asyncio
import contextvars
import logging
import threading
import weakref
from contextlib import contextmanager
from typing import Iterator

logger = logging.getLogger(__name__)

OPS = ("GET", "HEAD", "LIST", "OTHER")
# A chunk served from the shared local zarr store. It is a separate, UNBILLED operation: no S3
# request was made, so it is excluded from billed requests/bytes/cost and reported as `cache` (app/results/s3cost.py).
# The token lives in `app.s3_ops` so the reader can name it without `app.results` importing `app.core`.
from app.s3_ops import CACHE_OP

_ACTIVE: contextvars.ContextVar["Meter | None"] = contextvars.ContextVar("oc_s3_meter", default=None)
_DATASET: contextvars.ContextVar["str | None"] = contextvars.ContextVar("oc_s3_meter_dataset", default=None)
_INSTALL_LOCK = threading.Lock()


class Meter:
    """Thread-safe counters for one (list, phase): (dataset, op) -> [requests, bytes]."""

    def __init__(self, list_id: str | None, phase: str):
        self.list_id = list_id
        self.phase = phase
        self._lock = threading.Lock()
        self._counts: dict[tuple[str, str], list[int]] = {}
        self._instances: list[weakref.ref] = []
        # The shared-store leases and configs THIS metering block opened (released/enforced on exit,
        # scoped to the block so two concurrent jobs never release each other's leases).
        self.zarr_leases: list = []
        self.zarr_cfgs: list = []

    def bind(self, fs) -> None:
        with self._lock:
            self._instances.append(weakref.ref(fs))

    def close_sessions(self) -> None:
        """Close the HTTP sessions of the fresh s3fs instances this meter forced (they are never cached, so nobody
        else will): on the loop that opened them, else by closing the socket. Never raises."""
        with self._lock:
            refs, self._instances = self._instances, []
        for ref in refs:
            fs = ref()
            creator = getattr(fs, "_s3creator", None) if fs is not None else None
            if creator is None:
                continue
            try:
                type(fs).close_session(getattr(fs, "_oc_loop", None), creator)
            except Exception:  # noqa: BLE001 - cleanup is best-effort; the counts are already taken
                pass
            fs._s3 = None
            fs._s3creator = None

    def add(self, dataset: str, op: str, nbytes: int) -> None:
        with self._lock:
            slot = self._counts.setdefault((dataset, op), [0, 0])
            slot[0] += 1
            slot[1] += max(int(nbytes), 0)

    def rows(self) -> list[tuple[str, str, int, int]]:
        """[(dataset, op, requests, bytes)], sorted for a stable persisted order."""
        with self._lock:
            return sorted((ds, op, c[0], c[1]) for (ds, op), c in self._counts.items())

    def totals(self) -> dict[str, int]:
        rows = self.rows()
        return {"requests": sum(r[2] for r in rows), "bytes": sum(r[3] for r in rows)}

    @property
    def empty(self) -> bool:
        with self._lock:
            return not self._counts


def active() -> Meter | None:
    return _ACTIVE.get()


@contextmanager
def metering(list_id: str | None, phase: str, *, fresh: bool = False) -> Iterator[Meter]:
    """Open a meter for this context. Nested use keeps the OUTER meter (one run, one meter) unless `fresh=True`,
    which opens a NEW meter for `phase` and restores the outer one on exit (a processing job's post-commit
    map-window pre-build is measured as its own `precompute` phase, never counted into `analysis`)."""
    install()
    outer = _ACTIVE.get()
    if outer is not None and not fresh:
        yield outer
        return
    meter = Meter(list_id, phase)
    token = _ACTIVE.set(meter)
    try:
        yield meter
    finally:
        _ACTIVE.reset(token)
        meter.close_sessions()
        # The metering block is the boundary of every S3-reading job (analysis, precompute,
        # hydrate): on exit the shared-store leases this job held are released and one eviction pass runs.
        try:
            from app.core import zarr_store

            zarr_store.on_metering_exit(meter)
        except Exception:  # noqa: BLE001 - eviction never fails the job that just finished
            logger.warning("zarr_store eviction on metering exit failed", exc_info=True)


def record_cache_hit(dataset: str, nbytes: int = 0) -> None:
    """Count one unbilled read served from the shared local zarr store. No-op when no meter is active."""
    meter = _ACTIVE.get()
    if meter is not None:
        meter.add(dataset, CACHE_OP, nbytes)


@contextmanager
def dataset(cfg_key: str) -> Iterator[None]:
    """Name the dataset whose store is opened inside this block (what its requests are attributed to)."""
    token = _DATASET.set(cfg_key)
    try:
        yield
    finally:
        _DATASET.reset(token)


def metered_open_kwargs(kwargs: dict) -> dict:
    """The open kwargs, with a fresh (never cached, never shared) s3fs instance forced while a meter is active.
    Local opens (no storage_options) and unmetered opens are returned unchanged."""
    if _ACTIVE.get() is None or "storage_options" not in kwargs:
        return kwargs
    return {**kwargs, "storage_options": {**kwargs["storage_options"], "skip_instance_cache": True}}


def op_for(operation_name: str) -> str:
    if operation_name.startswith("Head"):
        return "HEAD"
    if operation_name.startswith("List"):
        return "LIST"
    if operation_name.startswith("Get"):
        return "GET"
    return "OTHER"


def _after_call_handler(meter: Meter, ds: str):
    def on_after_call(http_response=None, model=None, **_kwargs) -> None:
        op = op_for(getattr(model, "name", "") or "")
        nbytes = 0
        if op != "HEAD" and http_response is not None:
            try:
                nbytes = int((getattr(http_response, "headers", None) or {}).get("content-length") or 0)
            except (TypeError, ValueError):
                nbytes = 0
        meter.add(ds, op, nbytes)

    return on_after_call


def install() -> None:
    """Idempotently wrap s3fs.S3FileSystem so metered instances count their requests."""
    try:
        import s3fs
    except ImportError:  # no s3 support installed: nothing can be read from S3, nothing to count
        return
    cls = s3fs.S3FileSystem
    with _INSTALL_LOCK:
        if getattr(cls, "_oc_meter_installed", False):
            return
        orig_init = cls.__init__
        orig_set_session = getattr(cls, "set_session", None)
        if orig_set_session is None or not asyncio.iscoroutinefunction(orig_set_session):
            # an s3fs whose client setup this hook does not know: measure nothing rather than touch a run
            logger.warning("s3meter: s3fs %s has no async set_session; S3 reads are not measured",
                           getattr(s3fs, "__version__", "?"))
            cls._oc_meter_installed = True
            return

        def __init__(self, *args, **kwargs):
            orig_init(self, *args, **kwargs)
            meter = _ACTIVE.get()
            self._oc_meter = (meter, _DATASET.get() or "unknown") if meter is not None else None
            if meter is not None:
                meter.bind(self)

        async def set_session(self, *args, **kwargs):
            client = await orig_set_session(self, *args, **kwargs)
            tag = getattr(self, "_oc_meter", None)
            s3 = getattr(self, "_s3", None)
            if tag is not None and s3 is not None and getattr(s3, "_oc_meter_tag", None) is not tag:
                try:
                    s3.meta.events.register("after-call.s3", _after_call_handler(*tag))
                    s3._oc_meter_tag = tag
                    self._oc_loop = asyncio.get_running_loop()
                except Exception:  # noqa: BLE001 - a measurement hook never fails the read it observes
                    logger.warning("s3meter: could not hook an s3 client; its reads are not measured", exc_info=True)
            return client

        cls.__init__ = __init__
        cls.set_session = set_session
        cls._oc_meter_installed = True


# ── persistence ─────────────────────────────────────────────────────────────────────────────────────────────────────
# DDL lives in app/results/schema.py (the one DDL source): run DB `run_s3_metering`, display DB `s3_metering`.

def _priced_rows(meter: Meter, cost_model) -> list[list]:
    """[dataset, op, requests, bytes, get_per_1000, list_per_1000, transfer_per_gb, cost_usd, price_label] per metered row: the
    price and label each row is billed under, set here where it is FIRST written (the one cost formula, `s3cost.cost_usd`)."""
    from app.results import s3cost

    return [[ds, op, n, b, *s3cost.price_columns(cost_model, op, n, b)] for ds, op, n, b in meter.rows()]


def write_run(con, run_id: str, meter: Meter | None, cost_model=None) -> None:
    """The analysis meter rides in the run DB with the run's rows; the bridge carries it to the list at commit."""
    if meter is None or meter.empty:
        return
    con.executemany(
        "INSERT INTO run_s3_metering (run_id, phase, dataset, op, requests, bytes, "
        "get_per_1000, list_per_1000, transfer_per_gb, cost_usd, price_label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [[run_id, meter.phase, *row] for row in _priced_rows(meter, cost_model)],
    )


def write_display(display_db: str, meter: Meter | None, run_id: str | None = None, *,
                  connect_retry_s: float = 0.0, cost_model=None) -> None:
    """A post-commit phase (precompute / on-demand hydrate) appends its counts to the list's measurement; a read that
    belongs to no list (`meter.list_id` None) is appended with a NULL list_id.
    `connect_retry_s`: how long to wait out a same-process read-only holder of display_db."""
    if meter is None or meter.empty:
        return
    from app.results import dbconnect, schema

    con = dbconnect.connect(display_db, retry_s=connect_retry_s)
    try:
        con.execute(schema.DDL_S3_METERING)
        schema.migrate_s3_metering(con)
        list_name = None
        if meter.list_id is not None:
            try:
                found = con.execute("SELECT name FROM lists WHERE list_id = ?", [meter.list_id]).fetchone()
                list_name = found[0] if found else None
            except Exception:  # noqa: BLE001 - no lists table yet: the row simply carries no name
                list_name = None
        con.executemany(
            "INSERT INTO s3_metering (list_id, run_id, phase, dataset, op, requests, bytes, "
            "get_per_1000, list_per_1000, transfer_per_gb, cost_usd, price_label, list_name) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [[meter.list_id, run_id, meter.phase, *row, list_name] for row in _priced_rows(meter, cost_model)],
        )
    finally:
        con.close()


@contextmanager
def non_list_read(cfg, phase: str, dataset_key: str, *, display_db: str | None = None) -> Iterator[None]:
    """Meter a billed read that belongs to no list (the manifest GET, a source probe, a size check, a download) and
    append its counts to `s3_metering` with list_id NULL and this phase. Inside a block that is already metered the
    outer meter counts it, so nothing is counted twice. A failed measurement write never fails the read."""
    if active() is not None:
        with dataset(dataset_key):
            yield
        return
    meter = None
    try:
        with metering(None, phase) as meter, dataset(dataset_key):
            yield
    finally:
        try:
            write_display(display_db or cfg.output.duckdb_path, meter, connect_retry_s=cfg.output.connect_retry_s,
                          cost_model=cfg.datasets.cost_model)
        except Exception:  # noqa: BLE001 - a measurement write never fails the read it observes
            logger.warning("s3meter: could not record the %s read of %s", phase, dataset_key, exc_info=True)
