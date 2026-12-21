# SPDX-License-Identifier: Apache-2.0

"""The drain on the global grid.

The drain: ONE pin resolver, the ONE shared layer pass, native plus every enabled tier written over
`vizgrid.footprint(L)`, the store read-back before Ready, the ONE re-derivation re-pass, the outcome mapping,
the epoch restarts, cross-List sharing and the tag timing harness.

Synthetic sources are injected at the source open (`hydrate._open_layer_store`). Every store lives under a
tmp `cache_dir`; no test opens the served state.

Names that may not exist yet are reached through the module object (`vizgrid.list_pins`,
`vizgrid.run_layer_pass`, the `rederive=` keyword, `viz_worker.LAYER_DONE`) so each test fails on ITS OWN
assertion or call, not on a collection error that would red the whole file for one reason.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from app import tier_contract as tc
from app.core import viz_status, viz_worker, vizgrid
from app.results import integrity
from app.results.viz_status_vocab import IDLE_LOST

from tests.vizgrid_drain_support import (  # noqa: F401
    FACTORS,
    LIST_A,
    TCL_KEY,
    _LostWriter,
    _MarkSpy,
    _OrderSpy,
    _PassSpy,
    _alerts_state,
    _cfg,
    _clear_module_state,
    _drain,
    _geom_native,
    _inject,
    _native_chunk,
    _no_pyramid,
    _row,
    _seed_db,
    _seed_stores,
    _sidecar,
    _single_process,
    _sources,
    _tag,
)

pytestmark = pytest.mark.register


# ── one pin resolver ──────────────────────────────────────────────────────────────────────────────────────


def test_pins_moved(tmp_path: Path) -> None:
    """The resolver lives in vizgrid; render.py defines none; the routes call the moved one."""
    assert callable(vizgrid.list_pins)
    assert callable(vizgrid.calculable_editions)
    repo = Path(__file__).resolve().parents[2]
    render_source = (repo / "app" / "api" / "routers" / "render.py").read_text(encoding="utf-8")
    assert "def _viz_pins" not in render_source
    assert "def _viz_calculable_editions" not in render_source
    assert "vizgrid.list_pins(" in render_source
    assert "vizgrid.calculable_editions(" in render_source
    # no second resolver anywhere else in app/
    for path in (repo / "app").rglob("*.py"):
        source = path.read_text(encoding="utf-8")
        assert "def _viz_pins" not in source, path
        assert "def _viz_calculable_editions" not in source, path


def test_drain_uses_shared_pins(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A Complete row reads the pins ONCE at the pass start and ONCE again before the mark."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)

    calls: list[str] = []
    real = vizgrid.list_pins

    def list_pins(conn, cfg_, list_id):
        calls.append(list_id)
        return real(conn, cfg_, list_id)

    monkeypatch.setattr(vizgrid, "list_pins", list_pins)
    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.COMPLETE
    assert calls == [LIST_A, LIST_A], f"one read at the pass start, one before the mark: {calls}"
    assert not hasattr(viz_worker, "_viz_pins"), "the drain must not carry a second resolver"


# ── write, read back, then Ready ──────────────────────────────────────────────────────────────────────────


def test_drain_complete_after_read_back(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)
    order = _OrderSpy().install(monkeypatch)

    result = _drain(cfg, LIST_A)
    reads = order.reads()
    events = list(order.events)

    assert result.terminal == viz_status.COMPLETE
    assert result.reason == viz_worker.REASON_COMPLETE
    row = _row(db, LIST_A)
    assert row["status"] == viz_status.COMPLETE
    assert row["viz_contract"] == vizgrid.VIZGRID_CONTRACT == 1
    assert row["failure_reason"] is None

    # the store holds native over B and EVERY enabled tier, for every covered layer, and reads back ready
    geom = _geom_native(0, 64, 0, 64)
    for layer in vizgrid.CORE_LAYERS:
        edition = vizgrid.current_edition(cfg, layer)
        for factor in FACTORS:
            store = vizgrid.store_dir(cfg, layer, edition, factor)
            assert (store / "zarr.json").is_file(), (layer, factor)
        assert vizgrid.read_back(cfg, layer, edition, geom).outcome == "ready", layer

    # the read-back ran for every layer, and BEFORE the Ready claim
    assert len(reads) == len(vizgrid.CORE_LAYERS), reads
    assert all(read.endswith(":ready") for read in reads)
    assert events[-1] == "mark_complete", events[-3:]
    assert order.heartbeat_before_each_pass(), order.events


def test_no_pyramid(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The old pyramid is not touched at all: no tier compute, no binding, no tiers/.

    The pyramid and `app.core.tier` are gone, so the two "never called" assertions are STRUCTURAL: the
    worker holds no `tier` module reference at all, and the pyramid's root directory is never created."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)

    assert not hasattr(viz_worker, "tier"), "the pyramid carrier is retired"

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.COMPLETE
    assert _no_pyramid(cfg), "no tiers/ directory is created"


# ── the read-back refuses Ready, and the ONE re-pass re-derives ───────────────────────────────────────────


def test_rederive_damaged_chunk(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """(a) an undecodable native chunk is rewritten from the source and the row ends Complete."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    sources[TCL_KEY]["band_data"].values[0:8, 0:8] = 21.0
    spy = _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")
    _native_chunk(cfg, "tcl", edition).write_bytes(b"not a zarr chunk")

    passes = _PassSpy().install(monkeypatch, spy)
    order = _OrderSpy().install(monkeypatch)
    _tag(db, LIST_A)
    opens_before = spy.opens("tcl")

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.COMPLETE
    assert _row(db, LIST_A)["viz_contract"] == 1
    # the re-pass ran ONCE for tcl, with exactly the chunk the read-back named
    tcl_passes = passes.for_layer("tcl")
    assert len(tcl_passes) == 2, tcl_passes
    assert tcl_passes[0]["rederive"] == ()
    assert tcl_passes[1]["rederive"] == ((0, 0),)
    # The FIRST pass opens the source too (it reads the damaged window, finds fill, and copies);
    # the count is scoped PER PASS, not over the whole drain.
    assert tcl_passes[0]["opens_after"] - tcl_passes[0]["opens_before"] == 1
    assert tcl_passes[1]["opens_before"] == tcl_passes[0]["opens_after"], "no open between the passes"
    assert tcl_passes[1]["opens_after"] - tcl_passes[1]["opens_before"] == 1, "the re-pass opens once"
    assert spy.opens("tcl") == opens_before + 2, "the re-pass opens the source exactly once more"
    # the chunk decodes again and holds the SOURCE's pixels over the whole chunk within the source extent
    chunk = vizgrid.read_native(cfg, "tcl", edition, tc.NativeWindow(0, 0, 512, 512))
    assert chunk[0:8, 0:8].min() == 21, "the source's seeded pixels are back"
    assert np.all(chunk != vizgrid.NATIVE_FILL["tcl"]), "the whole chunk within the extent is calculated"
    # the mark came after the SECOND read-back
    reads = order.reads()
    tcl_reads = [read for read in reads if ":tcl:" in read]
    assert tcl_reads[0].endswith(":native_incomplete"), tcl_reads
    assert tcl_reads[1].endswith(":ready"), tcl_reads
    assert order.events[-1] == "mark_complete"


def test_write_lost_once_recovers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """(b) a publish that reports success and persists nothing on the FIRST write only: one re-pass."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    spy = _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)
    _LostWriter(layers={"tcl"}, times=1).install(monkeypatch)
    passes = _PassSpy().install(monkeypatch, spy)

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.COMPLETE
    assert _row(db, LIST_A)["viz_contract"] == 1
    assert len(passes.for_layer("tcl")) == 2, passes.for_layer("tcl")
    assert _native_chunk(cfg, "tcl", vizgrid.current_edition(cfg, "tcl")).is_file()


def test_write_never_persists_lost(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """(c) a writer that never persists: exactly one re-pass, no mark, the row Idle lost."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    spy = _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)
    _LostWriter(layers={"tcl"}, times=None).install(monkeypatch)
    passes = _PassSpy().install(monkeypatch, spy)
    marks = _MarkSpy().install(monkeypatch)

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.IDLE
    assert result.reason == IDLE_LOST
    assert marks.calls == 0, "a layer that never reads back must never claim Ready"
    tcl_passes = passes.for_layer("tcl")
    assert len(tcl_passes) == 2, "exactly ONE re-derivation re-pass"
    assert tcl_passes[1]["rederive"] == ((0, 0),), "the re-pass re-derives the chunk the read-back named"
    row = _row(db, LIST_A)
    assert row["status"] == viz_status.IDLE
    assert row["failure_reason"] == IDLE_LOST
    assert row["viz_contract"] is None, "an Idle row claims no contract"
    # the other layers did complete; the row's terminal is lost, not a failure
    assert _alerts_state(db, LIST_A) == integrity.COMPLETE, "K9: an Idle reason never flips the alerts state"


def test_sidecar_mismatch_recovers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """(d) a coarse sidecar that does not match is re-aggregated and the row ends Complete.

    The re-aggregation is `ensure_coarse`'s rule, so the drain's pass rebuilds the tile the moment it
    meets the mismatch; the ONE re-derivation re-pass (b/c) is the native-side recovery.
    """
    cfg = _cfg(tmp_path)
    sources = _sources()
    spy = _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")
    sidecar = _sidecar(cfg, "tcl", edition, 16)
    document = json.loads(sidecar.read_text(encoding="utf-8"))
    assert document, "the seeded store has a sidecar"
    sidecar.write_text(
        json.dumps({key: "0" * 16 for key in document}, sort_keys=True), encoding="utf-8"
    )
    _tag(db, LIST_A)

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.COMPLETE
    assert _row(db, LIST_A)["viz_contract"] == 1
    assert vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64)).outcome == "ready"
    repaired = json.loads(sidecar.read_text(encoding="utf-8"))
    assert "0" * 16 not in repaired.values(), "the sidecar was re-aggregated, not trusted"


def test_ensure_native_rederive(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The unit: `rederive` replaces the named chunk; an empty set still answers not_stored_chunk_unreadable."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    sources[TCL_KEY]["band_data"].values[0:8, 0:8] = 21.0
    spy = _inject(monkeypatch, sources)
    edition = vizgrid.current_edition(cfg, "tcl")
    win = vizgrid.footprint(_geom_native(0, 64, 0, 64))
    vizgrid.ensure_tiers(cfg, "tcl", edition, win)
    path = _native_chunk(cfg, "tcl", edition)
    damaged = b"not a zarr chunk"
    path.write_bytes(damaged)

    # empty set: byte-identical to the plain pass, and the source was opened
    opens_before = spy.opens("tcl")
    plain = vizgrid.ensure_native(cfg, "tcl", edition, win)
    assert plain.outcome == "not_stored_chunk_unreadable", plain.outcome
    assert path.read_bytes() == damaged, "the undecodable bytes are left in place"
    assert spy.opens("tcl") == opens_before + 1

    # the named chunk is replaced from the source, over the whole chunk within the source extent
    rederived = vizgrid.ensure_native(cfg, "tcl", edition, win, rederive=frozenset({(0, 0)}))
    assert rederived.outcome == "stored", rederived.outcome
    assert rederived.chunks_published == 1
    assert spy.opens("tcl") == opens_before + 2
    chunk = vizgrid.read_native(cfg, "tcl", edition, tc.NativeWindow(0, 0, 512, 512))
    assert chunk[0:8, 0:8].min() == 21
    assert np.all(chunk != vizgrid.NATIVE_FILL["tcl"])
