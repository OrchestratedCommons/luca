# SPDX-License-Identifier: Apache-2.0

"""Custom selections are exact, and density is exact for the default selections.

Synthetic sources are injected at the existing source open (`hydrate._open_layer_store`).
"""
from __future__ import annotations

from datetime import date, datetime
from pathlib import Path

import numpy as np
import pytest
import xarray as xr
import zarr

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import hydrate, vizgrid, vizgrid_coarse

PITCH = tc.LATTICE_PITCH_DEG
EPOCH = date(2014, 12, 31)
TCL_KEY = "tcl_zarr"
ALERTS_KEY = "int_dist_zarr"
SBTN_KEY = "sbtn_area_zarr"
JRC_KEY = "jrc_area_zarr"
OPT_IN = [1, 8, 16, 64, 320, 960, 4800, 14400]
ROW_OFFSET = 3
D = (date(2026, 12, 31) - EPOCH).days


class _FixedDatetime(datetime):
    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 6, 1, tzinfo=tz)


def _cfg(tmp_path: Path) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "src"),
            uris={
                "tcl_year": "tcl.zarr",
                "int_dist": "alerts.zarr",
                "sbtn_area": "sbtn.zarr",
                "jrc_area": "jrc.zarr",
            },
            cache_dir=str(tmp_path / "cache"),
        ),
        output=OutputConfig(duckdb_path=str(tmp_path / "results.duckdb")),
        viz=VizConfig(tier_factors=list(OPT_IN)),
    )


def _day(year: int, month: int, day: int) -> int:
    return (date(year, month, day) - EPOCH).days


def _coords(row_offset: int, nrows: int, col_offset: int, ncols: int):
    y = 90.0 - (row_offset + np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (col_offset + np.arange(ncols) + 0.5) * PITCH
    return y, x


def _tcl_source() -> xr.Dataset:
    y, x = _coords(ROW_OFFSET, 700, 0, 700)
    rows = np.arange(700)[:, None]
    cols = np.arange(700)[None, :]
    code = (rows * 7 + cols * 13) % 27
    values = np.where(code == 26, 255.0, code.astype("float32"))
    for factor, (ten, forty) in _BOUNDARY.items():
        _set_boundary(values, factor, ten, 10, 1)
        _set_boundary(values, factor, forty, 5, 2)
    return xr.Dataset({"band_data": (("y", "x"), values)}, coords={"y": y, "x": x})


def _alert_source() -> xr.Dataset:
    y, x = _coords(0, 700, 0, 700)
    rows = np.arange(700)[:, None]
    cols = np.arange(700)[None, :]
    days = 1 + ((rows * 31 + cols * 17) % 4382)
    classes = np.array([0.0, 2.0, 3.0, 4.0])[(rows + cols) % 4]
    return xr.Dataset(
        {
            "alert_date": (("y", "x"), days.astype("int32")),
            "confidence": (("y", "x"), classes.astype("float32")),
        },
        coords={"y": y, "x": x},
    )


def _presence_source() -> xr.Dataset:
    y, x = _coords(ROW_OFFSET, 700, 0, 700)
    rows = np.arange(700)[:, None]
    cols = np.arange(700)[None, :]
    values = ((rows * 5 + cols * 3) % 3 == 0).astype("float32")
    return xr.Dataset({"band_data": (("y", "x"), values)}, coords={"y": y, "x": x})


def _inject(monkeypatch: pytest.MonkeyPatch, sources: dict) -> None:
    def _open(cfg, ds_key, *, local_first=False, snapshot_out=None):
        value = sources.get(ds_key)
        if value is None:
            raise FileNotFoundError(ds_key)
        if snapshot_out is not None:
            snapshot_out.append(None)
        return value

    monkeypatch.setattr(hydrate, "_open_layer_store", _open)


def _blank_alert_source() -> xr.Dataset:
    """An alerts source whose every pixel is a calculated "no alert" (class 0, day 0)."""
    y, x = _coords(0, 700, 0, 700)
    return xr.Dataset(
        {
            "alert_date": (("y", "x"), np.zeros((700, 700), dtype="int32")),
            "confidence": (("y", "x"), np.zeros((700, 700), dtype="float32")),
        },
        coords={"y": y, "x": x},
    )


def _edition_latest() -> int:
    """The latest alert day the seeded alerts source holds: the pin for a real Year to Date."""
    rows = np.arange(700)[:, None]
    cols = np.arange(700)[None, :]
    return int(1 + ((rows * 31 + cols * 17) % 4382).max())


def _sources() -> dict:
    return {
        TCL_KEY: _tcl_source(),
        ALERTS_KEY: _alert_source(),
        SBTN_KEY: _presence_source(),
        JRC_KEY: _presence_source(),
    }


def _world(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(vizgrid_coarse, "datetime", _FixedDatetime)
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 700, 700)
    editions = {}
    for layer in ("tcl", "alerts", "sbtn", "jrc"):
        edition = vizgrid.current_edition(cfg, layer)
        assert vizgrid.ensure_native(cfg, layer, edition, win).outcome == "stored"
        editions[layer] = edition
    for factor in (8, 16, 64, 320):
        for layer in ("tcl", "alerts", "sbtn", "jrc"):
            assert vizgrid.ensure_coarse(cfg, layer, editions[layer], win, factor).outcome == "stored"
    return cfg, editions, win


CELLS = {8: [(14, 10), (20, 20)], 16: [(7, 20), (10, 10)], 64: [(2, 3), (5, 5)], 320: [(1, 1)]}
# Boundary cells for the default-selection density checks: one at exactly 10 % (cov 10, n 1)
# and one at exactly 40 % (cov 5, n 2).
_BOUNDARY = {8: ((14, 10), (30, 30)), 16: ((7, 20), (15, 30)), 64: ((2, 3), (5, 5))}


def _set_boundary(values: np.ndarray, factor: int, cell, cov: int, n: int) -> None:
    R, C = cell
    lr0 = R * factor - ROW_OFFSET
    lc0 = C * factor
    block = np.full((factor, factor), 255.0)
    flat = block.reshape(-1)
    flat[:n] = 21.0
    flat[n:cov] = 0.0
    values[lr0 : lr0 + factor, lc0 : lc0 + factor] = block


def _layout(cfg, layer, edition, factor):
    return vizgrid.layout_from_attrs(vizgrid._read_store_attrs(vizgrid.store_dir(cfg, layer, edition, factor)))


def _brute(layer, layout, native, r0, c0, factor, cell, sel):
    R, C = cell
    block = native[R * factor - r0 : (R + 1) * factor - r0, C * factor - c0 : (C + 1) * factor - c0]
    v = block.astype(np.int64)
    if layer == "tcl":
        calculated = v != 255
        representable = calculated & (v <= layout.tcl_last_code)
        positive = representable & np.isin(v, list(sel.tcl_codes))
    elif layer in ("sbtn", "jrc"):
        representable = v != 255
        positive = representable & (v == 1)
    else:
        last_year = layout.horizon[1]
        max_day = _day(last_year, 12, 31)
        calculated = v != 0xFFFF
        klass = (v >> 14) & 3
        day = v & 0x3FFF
        representable = calculated & (day <= max_day)
        class_ok = np.zeros(v.shape, dtype=bool)
        for code, name in ((1, "nominal"), (2, "high"), (3, "highest")):
            if name in sel.alert_classes:
                class_ok |= klass == code
        positive = (
            representable
            & (day >= int(sel.alert_day_lo))
            & (day <= int(sel.alert_day_hi))
            & class_ok
        )
    cov = int(representable.sum())
    n = int(positive.sum())
    if layer == "alerts":
        highest = bool((positive & (klass == 3)).any())
    else:
        highest = None
    return cov, n, bool(positive.any()), highest


def _band(cov, n, positive):
    if not positive:
        return 0
    if 10 * n < cov:
        return 1
    if 5 * n <= 2 * cov:
        return 2
    return 3


def _base_alert_sel(tcl_codes, lo, hi, classes=None, latest=D):
    return vizgrid.Selection(
        tcl_codes=frozenset(tcl_codes),
        alert_day_lo=lo,
        alert_day_hi=hi,
        alert_classes=frozenset(classes) if classes is not None else vizgrid.DEFAULT_ALERT_CLASSES,
        alert_latest_day=latest,
    )


# ── custom selections: counts ────────────────────────────────────────────────────────────────────────────────


def test_tcl_sets_exact(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, editions, win = _world(tmp_path, monkeypatch)
    pools = [frozenset({3, 5, 19, 20, 21, 25})]
    subsets: list[frozenset[int]] = []
    base = sorted(pools[0])
    for mask in range(1 << len(base)):
        subsets.append(frozenset(base[i] for i in range(len(base)) if mask & (1 << i)))
    rng = np.random.default_rng(20261011)
    for _ in range(200):
        subsets.append(frozenset(int(c) for c in rng.integers(1, 26, size=int(rng.integers(0, 6)))))

    for factor in (8, 16, 64, 320):
        for layer in ("tcl", "sbtn", "jrc"):
            edition = editions[layer]
            layout = _layout(cfg, layer, edition, factor)
            native = vizgrid.read_native(cfg, layer, edition, win)
            tile = vizgrid.read_coarse(cfg, layer, edition, factor, 0, 0)
            cells = CELLS[factor]
            for tcl_codes in subsets:
                sel = _base_alert_sel(tcl_codes, _day(2026, 1, 1), D)
                evaluation = vizgrid.evaluate_lanes(layer, tile, sel)
                for cell in cells:
                    cov, n, positive, _highest = _brute(
                        layer, layout, native, win.row0, win.col0, factor, cell, sel
                    )
                    assert bool(evaluation.positive[cell]) == positive, (layer, factor, cell, tcl_codes)


# ── custom selections: classes ───────────────────────────────────────────────────────────────────────────────


def test_alert_ranges_exact(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, editions, win = _world(tmp_path, monkeypatch)
    edition = editions["alerts"]
    ranges = [
        (_day(2019, 3, 1), _day(2019, 6, 30)),
        (_day(2020, 3, 10), _day(2020, 5, 20)),
        (_day(2019, 1, 15), _day(2019, 2, 10)),
        (_day(2020, 7, 5), _day(2020, 7, 20)),
        (_day(2020, 7, 5), _day(2020, 7, 5)),
        (_day(2015, 1, 1), _day(2015, 12, 31)),
        (_day(2016, 1, 1), _day(2017, 12, 31)),
        (_day(2017, 1, 1), _day(2018, 12, 31)),
        (_day(2018, 1, 1), _day(2019, 12, 31)),
        (_day(2019, 1, 1), _day(2019, 12, 31)),
        (_day(2020, 1, 1), _day(2020, 12, 31)),
        (_day(2026, 1, 1), _day(2027, 1, 1)),
    ]
    class_sets = [
        {"high", "highest"},
        {"nominal", "high", "highest"},
        {"highest"},
    ]
    tcl_default = frozenset(range(21, 26))
    for factor in (8, 16, 64, 320):
        layout = _layout(cfg, "alerts", edition, factor)
        native = vizgrid.read_native(cfg, "alerts", edition, win)
        for lo, hi in ranges:
            for classes in class_sets:
                sel = _base_alert_sel(tcl_default, lo, hi, classes)
                evaluation = vizgrid.evaluate_chunk(cfg, "alerts", edition, factor, 0, 0, sel)
                assert evaluation is not None
                for cell in CELLS[factor]:
                    _cov, _n, positive, highest = _brute(
                        "alerts", layout, native, win.row0, win.col0, factor, cell, sel
                    )
                    assert bool(evaluation.positive[cell]) == positive, (factor, cell, lo, hi, classes)
                    assert bool(evaluation.highest[cell]) == bool(highest), (factor, cell, lo, hi, classes)


# ── the highest class resolved from native at an edge month ──────────────────────────────────────────────────


def test_highest_in_edge_month_resolved_from_native(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # the cell is positive through a FULL month (a high alert in April), and its only
    # highest-class alert inside the range falls in a partially selected (edge) month (15 March).
    monkeypatch.setattr(vizgrid_coarse, "datetime", _FixedDatetime)
    cfg = _cfg(tmp_path)
    source = _blank_alert_source()
    adates = source["alert_date"].values
    aconf = source["confidence"].values
    adates[1, 1] = _day(2020, 4, 10)
    aconf[1, 1] = 3.0   # conf 3 -> class 2 (high), in the FULL April month
    adates[2, 2] = _day(2020, 3, 15)
    aconf[2, 2] = 4.0   # conf 4 -> class 3 (highest), in the EDGE March month only
    _inject(
        monkeypatch,
        {
            ALERTS_KEY: source,
            TCL_KEY: _tcl_source(),
            SBTN_KEY: _presence_source(),
            JRC_KEY: _presence_source(),
        },
    )
    win = tc.NativeWindow(0, 0, 700, 700)
    edition = vizgrid.current_edition(cfg, "alerts")
    assert vizgrid.ensure_native(cfg, "alerts", edition, win).outcome == "stored"
    assert vizgrid.ensure_coarse(cfg, "alerts", edition, win, 8).outcome == "stored"

    sel = _base_alert_sel(range(21, 26), _day(2020, 3, 10), _day(2020, 5, 20))
    tile = vizgrid.read_coarse(cfg, "alerts", edition, 8, 0, 0)
    lanes = vizgrid.evaluate_lanes("alerts", tile, sel)
    assert bool(lanes.positive[0, 0]), "positive through the full April month"
    assert bool(lanes.edge_cells[0, 0]), "the highest-only-in-edge cell needs native resolution"
    evaluation = vizgrid.evaluate_chunk(cfg, "alerts", edition, 8, 0, 0, sel)
    assert evaluation is not None
    assert bool(evaluation.positive[0, 0])
    assert bool(evaluation.highest[0, 0]), "highest is resolved from the stored native (F-1)"


def test_edge_resolution_opens_native_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # edge resolution opens the native store ONCE for the whole coarse chunk, not once per edge
    # cell (which could be up to 512*512 opens).
    monkeypatch.setattr(vizgrid_coarse, "datetime", _FixedDatetime)
    cfg = _cfg(tmp_path)
    source = _blank_alert_source()
    adates = source["alert_date"].values
    aconf = source["confidence"].values
    # Six positives, each in its own f8 coarse cell, all inside the PARTIAL March 2020 month.
    seeded = [(1, 1), (9, 9), (17, 17), (25, 25), (33, 33), (41, 41)]
    for r, c in seeded:
        adates[r, c] = _day(2020, 3, 15)
        aconf[r, c] = 3.0  # conf 3 -> class 2 (high)
    _inject(
        monkeypatch,
        {
            ALERTS_KEY: source,
            TCL_KEY: _tcl_source(),
            SBTN_KEY: _presence_source(),
            JRC_KEY: _presence_source(),
        },
    )
    win = tc.NativeWindow(0, 0, 700, 700)
    edition = vizgrid.current_edition(cfg, "alerts")
    assert vizgrid.ensure_native(cfg, "alerts", edition, win).outcome == "stored"
    assert vizgrid.ensure_coarse(cfg, "alerts", edition, win, 8).outcome == "stored"

    sel = _base_alert_sel(range(21, 26), _day(2020, 3, 10), _day(2020, 5, 20))
    tile = vizgrid.read_coarse(cfg, "alerts", edition, 8, 0, 0)
    lanes = vizgrid.evaluate_lanes("alerts", tile, sel)
    edge = [tuple(int(v) for v in cell) for cell in np.argwhere(lanes.edge_cells)]
    assert len(edge) >= len(seeded), edge

    opens: list[str] = []
    real_open = zarr.open_array

    def _counting_open(*args, **kwargs):
        opens.append(str(args[0]) if args else "")
        return real_open(*args, **kwargs)

    monkeypatch.setattr(zarr, "open_array", _counting_open)
    evaluation = vizgrid.evaluate_chunk(cfg, "alerts", edition, 8, 0, 0, sel)
    monkeypatch.setattr(zarr, "open_array", real_open)
    assert evaluation is not None
    assert len(opens) == 2, f"one open for the coarse chunk + ONE for native, got {len(opens)}"
    for r, c in seeded:
        assert bool(evaluation.positive[r // 8, c // 8]), (r, c)


# The tests below compare against the oracle's own coarsening.


# ── density for the default selections ───────────────────────────────────────────────────────────────────────


def _density_selections() -> list[tuple[str, vizgrid.Selection, int]]:
    """(layer, selection, factor) tuples for the exact default selections."""
    tcl_default = vizgrid.default_selection(2025, D)
    selections: list[tuple[str, vizgrid.Selection, int]] = []
    for factor in (8, 16, 64):
        selections.append(("tcl", tcl_default, factor))
        selections.append(("tcl", _base_alert_sel(range(20, 26), _day(2026, 1, 1), D), factor))
        selections.append(("tcl", _base_alert_sel(list(range(1, 20)) + [21], _day(2026, 1, 1), D), factor))
        selections.append(("alerts", vizgrid.default_selection(2025, D), factor))
        selections.append(("alerts", _base_alert_sel(range(21, 26), _day(2026, 1, 1), D), factor))
        # "Year to Date": 1 Jan of the edition latest's year -> the edition latest. The pin is
        # the TRUE latest day the stored native holds, so `_month_masks` sees the real edition end.
        latest = _edition_latest()
        selections.append(
            ("alerts", _base_alert_sel(range(21, 26), _day(2026, 1, 1), latest, latest=latest), factor)
        )
        selections.append(("alerts", _base_alert_sel(range(21, 26), _day(2015, 1, 1), _day(2015, 12, 31)), factor))
        selections.append(("alerts", _base_alert_sel(range(21, 26), _day(2019, 1, 1), _day(2019, 12, 31)), factor))
        selections.append(("alerts", _base_alert_sel(range(21, 26), _day(2020, 1, 1), D), factor))
        selections.append(("alerts", _base_alert_sel(range(21, 26), _day(2026, 1, 1), D), factor))
        selections.append(("sbtn", _base_alert_sel(range(21, 26), _day(2026, 1, 1), D), factor))
        selections.append(("jrc", _base_alert_sel(range(21, 26), _day(2026, 1, 1), D), factor))
    return selections


def test_density_exact_defaults(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, editions, win = _world(tmp_path, monkeypatch)

    default = vizgrid.default_selection(2025, D)
    assert default == vizgrid.Selection(
        frozenset(range(21, 26)), _day(2026, 1, 1), D, vizgrid.DEFAULT_ALERT_CLASSES, D
    )
    assert vizgrid.density_exact("tcl", None, default) is True
    assert vizgrid.density_exact("alerts", None, default) is True
    assert vizgrid.density_exact("sbtn", None, default) is True

    for layer, sel, factor in _density_selections():
        edition = editions[layer]
        layout = _layout(cfg, layer, edition, factor)
        native = vizgrid.read_native(cfg, layer, edition, win)
        if layer == "alerts":
            evaluation = vizgrid.evaluate_chunk(cfg, layer, edition, factor, 0, 0, sel)
        else:
            tile = vizgrid.read_coarse(cfg, layer, edition, factor, 0, 0)
            evaluation = vizgrid.evaluate_lanes(layer, tile, sel)
        assert evaluation.density_exact is True, (layer, factor)
        for cell in CELLS[factor]:
            cov, n, positive, _highest = _brute(layer, layout, native, win.row0, win.col0, factor, cell, sel)
            expected_band = _band(cov, n, positive)
            assert int(evaluation.band[cell]) == expected_band, (layer, factor, cell, sel)
            assert bool(evaluation.positive[cell]) == positive

    # Boundary cells: exactly 10 % and exactly 40 %.
    for factor in (8, 16, 64):
        edition = editions["tcl"]
        tile = vizgrid.read_coarse(cfg, "tcl", edition, factor, 0, 0)
        sel = vizgrid.default_selection(2025, D)
        evaluation = vizgrid.evaluate_lanes("tcl", tile, sel)
        layout = _layout(cfg, "tcl", edition, factor)
        native = vizgrid.read_native(cfg, "tcl", edition, win)
        for cell, want_band in ((_BOUNDARY[factor][0], 2), (_BOUNDARY[factor][1], 2)):
            cov, n, positive, _highest = _brute("tcl", layout, native, win.row0, win.col0, factor, cell, sel)
            assert (cov, n) in ((10, 1), (5, 2)), (factor, cell, cov, n)
            assert int(evaluation.band[cell]) == want_band


def test_year_to_date_pin_is_the_edition_latest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # a real "Year to Date" is 1 Jan of the edition latest's year -> the edition latest, and the
    # pin must BE the edition latest. A pin EARLIER than the stored native (the old case's 2025-06-30)
    # makes `evaluate_lanes` count the whole year from `n_<year>` while brute force counts only the
    # range: the November alerts below would be over-selected and the band would come out 2 instead of 1.
    monkeypatch.setattr(vizgrid_coarse, "datetime", _FixedDatetime)
    cfg = _cfg(tmp_path)
    source = _blank_alert_source()
    adates = source["alert_date"].values
    aconf = source["confidence"].values
    adates[0, 0] = _day(2026, 1, 15)
    aconf[0, 0] = 3.0
    for col in range(1, 7):
        adates[0, col] = _day(2026, 11, 15)
        aconf[0, col] = 3.0
    _inject(
        monkeypatch,
        {
            ALERTS_KEY: source,
            TCL_KEY: _tcl_source(),
            SBTN_KEY: _presence_source(),
            JRC_KEY: _presence_source(),
        },
    )
    win = tc.NativeWindow(0, 0, 700, 700)
    edition = vizgrid.current_edition(cfg, "alerts")
    assert vizgrid.ensure_native(cfg, "alerts", edition, win).outcome == "stored"
    assert vizgrid.ensure_coarse(cfg, "alerts", edition, win, 8).outcome == "stored"

    latest = _day(2026, 11, 15)  # the true latest alert day this edition holds
    sel = _base_alert_sel(range(21, 26), _day(2026, 1, 1), latest, latest=latest)
    assert vizgrid.density_exact("alerts", None, sel) is True
    evaluation = vizgrid.evaluate_chunk(cfg, "alerts", edition, 8, 0, 0, sel)
    assert evaluation is not None
    layout = _layout(cfg, "alerts", edition, 8)
    native = vizgrid.read_native(cfg, "alerts", edition, win)
    cov, n, positive, _highest = _brute(
        "alerts", layout, native, win.row0, win.col0, 8, (0, 0), sel
    )
    assert bool(evaluation.positive[0, 0]) == positive
    assert int(evaluation.band[0, 0]) == _band(cov, n, positive) == 2
    assert (cov, n) == (64, 7), (cov, n)


# ── density: further default selections ──────────────────────────────────────────────────────────────────────


def test_inexact_flagged(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, editions, win = _world(tmp_path, monkeypatch)
    inexact = [
        ("alerts", _base_alert_sel(range(21, 26), _day(2019, 3, 1), _day(2019, 6, 30))),
        ("alerts", _base_alert_sel(range(21, 26), _day(2020, 3, 10), _day(2020, 5, 20))),
        ("alerts", _base_alert_sel(range(21, 26), _day(2020, 1, 1), D, {"highest"})),
        ("alerts", _base_alert_sel(range(21, 26), _day(2020, 1, 1), D, {"nominal", "high", "highest"})),
        ("tcl", _base_alert_sel({5, 21}, _day(2026, 1, 1), D)),
    ]
    for layer, sel in inexact:
        for factor in (8, 16, 64, 320):
            edition = editions[layer]
            layout = _layout(cfg, layer, edition, factor)
            native = vizgrid.read_native(cfg, layer, edition, win)
            if layer == "alerts":
                evaluation = vizgrid.evaluate_chunk(cfg, layer, edition, factor, 0, 0, sel)
            else:
                tile = vizgrid.read_coarse(cfg, layer, edition, factor, 0, 0)
                evaluation = vizgrid.evaluate_lanes(layer, tile, sel)
            assert evaluation.density_exact is False, (layer, factor, sel)
            for cell in CELLS[factor]:
                _cov, _n, positive, _highest = _brute(
                    layer, layout, native, win.row0, win.col0, factor, cell, sel
                )
                assert bool(evaluation.positive[cell]) == positive, (layer, factor, cell, sel)
                if positive:
                    assert int(evaluation.band[cell]) == 3, (layer, factor, cell, sel)
