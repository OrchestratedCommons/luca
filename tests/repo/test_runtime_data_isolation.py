# SPDX-License-Identifier: Apache-2.0

"""Guard: no test resolves the checkout's real runtime `data/` folder.

The config defaults that live under `data/` are CWD-relative, so a test that builds a config without naming them would
resolve the checkout's own data/ -- a developer's encrypted credential store, encrypted with a master key this process
does not have. The app then correctly refuses the store loudly ("stored credential is unreadable"), which is the right
production behaviour but makes 100+ unrelated tests fail on that developer's machine. `tests/conftest.py`
(`_isolate_runtime_data_dir`) points every such default at the test's own scratch data dir instead.

These tests plant a decoy unreadable store and a decoy source store in a temp "checkout" that becomes the CWD, and
assert no default path and no credential read reaches them. The decoys are random bytes written inside this test's own
tmp dir: nothing is ever created in, read from, or copied out of a real data/ folder.
"""

from __future__ import annotations

import json
import secrets
from pathlib import Path

import pytest

_S3_SOURCE = {"location": "s3://decoy-bucket/int_dist", "requester_pays": True, "source_kind": "s3"}
# A decoy source for the dataset the spawn-context worker reads. Its location is a LOCAL path that does not exist, so
# a process that takes this decoy fails loudly and immediately (no bucket, no network) instead of reading the
# fixture's source. The decoy's content is arbitrary: what is asserted is that nobody reads it.
_DECOY_PIXEL_SOURCE = {"location": "/nonexistent-decoy/pixel.area.v1.zarr", "source_kind": "local"}


def _decoy_checkout(tmp_path: Path, monkeypatch) -> Path:
    """A temp checkout root holding a real-looking runtime data/ folder, made the CWD for one test.

    The `.enc.json` files are random bytes: not JSON, not readable, and not encrypted with any key this process has --
    reading one fails exactly as a developer's store encrypted under a different master key does.
    """
    root = tmp_path / "decoy-checkout"
    store = root / "data" / "secrets.d"
    store.mkdir(parents=True)
    (store / "dataset_source_s3.enc.json").write_bytes(secrets.token_bytes(96))
    (store / "planet.enc.json").write_bytes(secrets.token_bytes(96))
    (root / "data" / "source_config.json").write_text(
        json.dumps({"sources": {"int_dist": _S3_SOURCE, "pixel_area": _DECOY_PIXEL_SOURCE}}), encoding="utf-8"
    )
    (root / "secret.key").write_bytes(secrets.token_bytes(32))
    monkeypatch.chdir(root)
    return root


_DECOY_EDITION = "0123456789abcdef"
# a schema-INVALID overlay: a load that reads it fails loudly instead of quietly overriding a live limit
_DECOY_OVERLAY_INVALID = "analysis:\n  os_reserve_gb: -1\n"
# a VALID overlay whose live limit would answer 1 GB instead of the config's 50
_DECOY_OVERLAY_VALID = "datasets:\n  zarr_store:\n    max_gb: 1\n"


def _decoy_runtime_data(root: Path, overlay: str = _DECOY_OVERLAY_INVALID) -> None:
    """The rest of a developer's runtime data/ -- and the tracked example that NAMES those paths.

    `data/cache/vizgrid/...` is one map-store edition (what the Map visualizations card lists);
    `data/runtime-overlay.yaml` is the caller's decoy (see the two constants); `dataset_profiles.json` and
    `upstream-manifest-snapshot.json` are the stores that sit beside the source store. Every byte is a decoy written
    inside this test's own tmp dir.
    """
    data = root / "data"
    edition = data / "cache" / "vizgrid" / "v1" / "alerts" / _DECOY_EDITION / "f1"
    edition.mkdir(parents=True)
    (edition / "0_0.bin").write_bytes(b"decoy-chunk")
    (data / "runtime-overlay.yaml").write_text(overlay, encoding="utf-8")
    (data / "dataset_profiles.json").write_text(json.dumps({"profiles": {}, "active": None}), encoding="utf-8")
    (data / "upstream-manifest-snapshot.json").write_text("{not json", encoding="utf-8")
    # the tracked example is what makes a default-path load resolve these paths: it NAMES them.
    (root / "config.example.yaml").write_text(
        "datasets:\n"
        "  root: ./data/current\n"
        "  source_store_path: ./data/source_config.json\n"
        "  cache_dir: ./data/cache\n"
        "  uris:\n"
        '    pixel_area: "{root}/v5/area_m_10m_f32.zarr"\n'
        "runtime:\n"
        "  overlay_path: ./data/runtime-overlay.yaml\n"
        "security:\n"
        "  secret_key_file: ./secret.key\n"
        "  secret_store_dir: ./data/secrets.d\n",
        encoding="utf-8",
    )


def test_default_paths_never_point_into_the_checkout_data_dir(tmp_path, monkeypatch):
    from app.config import AppConfig, DatasetConfig
    from app.core import secretstore

    decoy = _decoy_checkout(tmp_path, monkeypatch)
    cfg = AppConfig(datasets=DatasetConfig(uris={}))  # every runtime path left at its default

    resolved = {
        "datasets.root": cfg.datasets.root,
        "datasets.source_store_path": cfg.datasets.source_store_path,
        "datasets.cache_dir": cfg.datasets.cache_dir,
        "security.secret_store_dir": cfg.security.secret_store_dir,
        "security.secret_key_file": cfg.security.secret_key_file,
        # state_dir defaults to None and resolves through LUC_ANALYTICS_STATE_DIR: assert the EFFECTIVE dir.
        "security.state_dir (effective)": str(secretstore._state_dir(cfg)),
    }
    for name, value in resolved.items():
        path = Path(value).resolve()
        assert not path.is_relative_to(decoy.resolve()), f"{name} resolves into the checkout: {path}"


def test_a_config_validated_from_a_mapping_never_resolves_the_checkout_data_dir(tmp_path, monkeypatch):
    """`load_config` builds its config by VALIDATING a mapping, which never runs the models' `__init__`: the class
    default (pinned in the fixture) is not consulted there, so the same rule must hold for the mapping path."""
    from app.config import AppConfig

    decoy = _decoy_checkout(tmp_path, monkeypatch)
    cfg = AppConfig(**{"datasets": {"uris": {}}})  # what load_config validates

    resolved = {
        "datasets.source_store_path": cfg.datasets.source_store_path,
        "datasets.cache_dir": cfg.datasets.cache_dir,
        "security.secret_store_dir": cfg.security.secret_store_dir,
    }
    for name, value in resolved.items():
        path = Path(value).resolve()
        assert not path.is_relative_to(decoy.resolve()), f"{name} resolves into the checkout: {path}"


def test_credential_read_never_touches_the_checkout_store(tmp_path, monkeypatch):
    """The read that failed the 123 tests: the encrypted store's presence check, reached from dataset credentials."""
    from app.config import AppConfig, DatasetConfig
    from app.core import secretstore

    _decoy_checkout(tmp_path, monkeypatch)
    cfg = AppConfig(datasets=DatasetConfig(uris={}))

    # Reading the decoy ciphertext raises (not JSON / not decryptable); an isolated store is simply absent.
    assert secretstore.is_store_present("dataset_source_s3", cfg) is False


def test_source_store_never_reads_the_checkout_source_config(tmp_path, monkeypatch):
    from app.config import AppConfig, DatasetConfig
    from app.core import sourceconfig

    _decoy_checkout(tmp_path, monkeypatch)
    cfg = AppConfig(datasets=DatasetConfig(uris={}))

    # The decoy store names an s3 source `int_dist`; the config names no datasets, so `int_dist` must stay unknown.
    with pytest.raises(KeyError):
        sourceconfig.effective_uri(cfg, "int_dist")


def test_spawned_child_never_reads_the_checkout_data_dir(tmp_path, monkeypatch):
    """A spawn-context child runs NO pytest fixture, so the fixture above never reaches it.

    This is the failing mode the combined build showed: the child rebuilt its config from the checkout's CWD, read
    the checkout's `data/source_config.json`, and opened the source THAT named (`s3://.../pixel.area.v1.zarr`, a
    bucket the fixture never mentioned) instead of the fixture's. The child must read the source its parent named.
    """
    import multiprocessing as mp

    import numpy as np

    from tests.zarr_store_support import BUCKET, KEY, make_source, process_worker

    decoy = _decoy_checkout(tmp_path, monkeypatch)
    srv, _src = make_source(tmp_path)
    payload = {
        "repo_root": str(Path(__file__).resolve().parents[2]),
        "endpoint": srv.endpoint_url,
        "root_uri": f"s3://{BUCKET}",
        "uri": f"s3://{BUCKET}/{KEY}.zarr",
        "cfg_key": KEY,
        "store_root": str(tmp_path / "zstore"),
        "cache_dir": str(tmp_path / "cache"),
        "runtime_data_dir": str(tmp_path / "child-runtime"),
    }
    ctx = mp.get_context("spawn")
    with ctx.Pool(1) as pool:
        values = pool.map(process_worker, [payload])

    np.testing.assert_array_equal(np.asarray(values[0]), np.arange(16, dtype=np.float32).reshape(4, 4))
    assert not (decoy / "data" / "cache").exists(), "the child wrote into the checkout's data/"


def test_a_config_file_that_names_the_defaults_never_resolves_the_checkout_data_dir(tmp_path, monkeypatch):
    """The tracked `config.example.yaml` NAMES the runtime defaults, so `load_config("config.yaml")` -- the path
    `app.api.deps.get_config` uses -- resolved the checkout's `data/` no matter what the class defaults said.

    The decoy checkout carries that example plus a real-looking `data/`: a map-store edition, a schema-INVALID
    runtime overlay, a source store, the profiles/snapshot stores and an unreadable credential store. The load must
    succeed (the decoy overlay is never validated) and every effective path must sit outside the decoy checkout.
    """
    from app.api import deps
    from app.config import load_config
    from app.core import profiles, upstream, zarr_store

    decoy = _decoy_checkout(tmp_path, monkeypatch)
    _decoy_runtime_data(decoy)
    deps.get_config.cache_clear()

    cfg = load_config("config.yaml")

    resolved = {
        "datasets.root": cfg.datasets.root,
        "datasets.source_store_path": cfg.datasets.source_store_path,
        "datasets.cache_dir": cfg.datasets.cache_dir,
        "datasets zarr store root": str(zarr_store.store_root(cfg)),
        "datasets profiles store": str(profiles.store_path(cfg)),
        "datasets upstream snapshot": str(upstream.snapshot_path(cfg)),
        "runtime.overlay_path": cfg.runtime.overlay_path,
        "runtime overlay (resolved)": cfg._load_resolved_paths["overlay_path"],
        "security.secret_store_dir": cfg.security.secret_store_dir,
        "security.secret_key_file": cfg.security.secret_key_file,
    }
    for name, value in resolved.items():
        path = Path(value).resolve()
        assert not path.is_relative_to(decoy.resolve()), f"{name} resolves into the checkout: {path}"


def test_the_map_data_card_lists_no_editions_from_the_checkout_cache(tmp_path, monkeypatch):
    """The reported failure: `GET /api/settings/map-data` listed the checkout's `data/cache/vizgrid` editions.

    The route reads the process config (`Depends(get_config)`), so this asserts the card on a decoy checkout whose
    map store holds one edition: a fresh install lists none of it.
    """
    import duckdb
    from fastapi.testclient import TestClient

    from app.api import deps
    from app.api.main import create_app
    from app.core import viz_status

    decoy = _decoy_checkout(tmp_path, monkeypatch)
    _decoy_runtime_data(decoy, overlay=_DECOY_OVERLAY_VALID)
    deps.get_config.cache_clear()

    db = tmp_path / "results.duckdb"
    con = duckdb.connect(str(db))
    try:
        viz_status._ensure_table(con)   # what the map worker leaves behind on an empty volume
    finally:
        con.close()

    app = create_app()
    app.dependency_overrides[deps.get_db] = lambda: duckdb.connect(str(db), read_only=True)
    r = TestClient(app).get("/api/settings/map-data")

    assert r.status_code == 200, r.text
    assert r.json()["editions"] == []


def test_a_directly_built_config_never_reads_the_checkout_runtime_overlay(tmp_path, monkeypatch):
    """A config built in a test carries no load-time paths, so its overlay default is CWD-relative and was read live
    by `zarr_store.max_gb` from the checkout's `data/runtime-overlay.yaml`. The decoy overlay would answer 1 GB."""
    from app.config import AppConfig, DatasetConfig
    from app.core import zarr_store

    decoy = _decoy_checkout(tmp_path, monkeypatch)
    _decoy_runtime_data(decoy, overlay=_DECOY_OVERLAY_VALID)

    cfg = AppConfig(datasets=DatasetConfig(uris={}))

    assert zarr_store.max_gb(cfg) == 50.0
    assert not Path(cfg.runtime.overlay_path).resolve().is_relative_to(decoy.resolve())


def test_the_pins_scratch_example_is_never_observed_half_written(tmp_path):
    """A concurrent `load_config` reads the pin's scratch `config.example.yaml`: it must never see a half-written one.

    `get_config` is reached from request threads, so a second thread can be inside `load_config` -- reading this
    file -- while the pin writes it. An in-place write truncates before it fills, so the reader could load a document
    with whole sections missing (`datasets.uris` is required) and the route answered 500. The write publishes by
    atomic replace, so a reader sees no file yet or the whole document.
    """
    import threading

    import yaml

    from tests.runtime_data_paths import _write_scratch_example, class_defaults, scratch_data_defaults

    tracked = yaml.safe_load(Path("config.example.yaml").read_text(encoding="utf-8"))
    tracked["padding"] = {f"k{i}": "x" * 200 for i in range(4000)}   # a write long enough to overlap a reader
    example = tmp_path / "config.example.yaml"
    example.write_text(yaml.safe_dump(tracked, sort_keys=False), encoding="utf-8")

    root = tmp_path / "scratch"
    values, defaults = scratch_data_defaults(root), class_defaults()
    target = root / "config.example.yaml"
    written = threading.Event()

    def writer() -> None:
        _write_scratch_example(example, root, values, defaults)
        written.set()

    thread = threading.Thread(target=writer)
    thread.start()
    torn: list[str] = []
    while not written.is_set():
        try:
            text = target.read_text(encoding="utf-8")
        except FileNotFoundError:
            continue
        try:
            document = yaml.safe_load(text)
        except yaml.YAMLError:
            torn.append("invalid yaml")
            continue
        if not isinstance(document, dict) or "datasets" not in document:
            torn.append(f"truncated to {len(text)} bytes")
    thread.join()

    assert not torn, f"{len(torn)} half-written reads, first: {torn[0]}"
    assert yaml.safe_load(target.read_text(encoding="utf-8"))["datasets"]
