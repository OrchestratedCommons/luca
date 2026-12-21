# SPDX-License-Identifier: Apache-2.0
"""The runtime `data/` defaults, in ONE place, so an in-process test and a spawned child pin them alike.

Every path the config defaults to inside the runtime `data/` folder is CWD-relative (`datasets.root`,
`datasets.source_store_path`, `datasets.cache_dir`, `runtime.overlay_path`, `security.secret_store_dir`,
`security.secret_key_file`). A checkout that has a developer's own `data/` therefore hands that store to any config
which does not name those paths: the app then reads a source the test never meant (a different bucket), lists the
checkout's map-store editions (`data/cache/vizgrid`), applies the checkout's live runtime overlay, or refuses the
credential store loudly ("stored credential is unreadable"). All of those are correct production behaviour and
unrelated test failures.

Four routes reach a default, and the pin closes all four:

1. a model's `__init__` (`DatasetConfig(uris={})`) -- `pin_runtime_data_dir` fills the defaults there;
2. a config VALIDATED from a mapping (`AppConfig(**merged)`, how `load_config` builds one) -- pydantic's compiled
   schema builds the nested models and never runs their `__init__`, so the same fixture fills the mapping;
3. `load_config("config.yaml")` -- the DEFAULT path merges the tracked `config.example.yaml`, which NAMES the
   defaults in a file, so no class-default pin can reach them (`_pin_config_loader`);
4. the runtime overlay of a config a test built itself -- it carries no load-time paths, so its overlay default was
   resolved against the test's CWD on every `zarr_store.max_gb` call (`_pin_overlay_consumers`).

`runtime.overlay_path` is pinned at those CONSUMERS, never on `RuntimeConfig` itself: `load_config` and the memory
PUT compare `cfg.runtime.overlay_path` against `RuntimeConfig().overlay_path` as the "left at the default" sentinel,
so rewriting the class default would make a config file that names the documented default look like an operator
choice (and fail its missing-parent allowance).

`tests/conftest.py`'s autouse fixture applies all of this per test. A spawn-context child runs NO pytest fixture, so
a worker that builds a config inside a child must call `pin_child_runtime_data` with a scratch dir the parent hands
it: the same rule, applied at the only place a child can apply it.
"""

from __future__ import annotations

import contextlib
import os
import sys
import threading
from collections.abc import Mapping
from pathlib import Path
# model name -> {field: leaf under data/}; the leaves are the config's own default filenames.
DATA_DEFAULT_LEAVES: dict[str, dict[str, str]] = {
    "DatasetConfig": {"root": "current", "source_store_path": "source_config.json", "cache_dir": "cache"},
    "SecurityConfig": {"secret_store_dir": "secrets.d", "secret_key_file": "secret.key"},
    "RuntimeConfig": {"overlay_path": "runtime-overlay.yaml"},
}

# model name -> the AppConfig section that holds it.
SECTIONS: dict[str, str] = {"DatasetConfig": "datasets", "SecurityConfig": "security", "RuntimeConfig": "runtime"}

# the models whose `__init__` the pin fills; `RuntimeConfig` is pinned at its consumers instead (see the module doc)
CONSTRUCTOR_PINNED: tuple[str, ...] = ("DatasetConfig", "SecurityConfig")

# the one load a real-data run makes against the deployer's own config.yaml (see `the_deployer_config`)
_UNPINNED_LOADS = 0


def scratch_data_defaults(scratch: str | Path) -> dict[str, dict[str, str]]:
    """Every default path, resolved under `<scratch>/data` (the test's own scratch dir)."""
    root = Path(scratch) / "data"
    return {
        model: {field: str(root / leaf) for field, leaf in leaves.items()}
        for model, leaves in DATA_DEFAULT_LEAVES.items()
    }


def class_defaults() -> dict[str, dict[str, str]]:
    """The same leaves' values as DECLARED on the models -- the strings a config file names."""
    from app.config import DatasetConfig, RuntimeConfig, SecurityConfig

    models = {"DatasetConfig": DatasetConfig, "SecurityConfig": SecurityConfig, "RuntimeConfig": RuntimeConfig}
    return {
        model: {field: str(models[model].model_fields[field].default) for field in leaves}
        for model, leaves in DATA_DEFAULT_LEAVES.items()
    }


def pin_runtime_data_dir(scratch: str | Path, monkeypatch) -> dict[str, dict[str, str]]:
    """Fill each config default from `scratch` for the rest of the test; a path the test names itself is kept.

    Two construction paths reach a default: `DatasetConfig(uris={})` runs the model's `__init__`, while a config
    VALIDATED from a mapping (`AppConfig(**merged)`, which is how `load_config` builds one, and `AppConfig()` with
    no `datasets` key) builds its nested models through the compiled schema and never runs theirs. So the pin fills
    both: each model's `__init__`, and the mapping `AppConfig.__init__` validates. The tracked `config.example.yaml`
    (which names the defaults) and the runtime overlay's consumers are pinned by their own helpers below.
    """
    from app.config import AppConfig, DatasetConfig, SecurityConfig

    root = Path(scratch)
    (root / "data").mkdir(parents=True, exist_ok=True)   # the overlay's parent: a default-path load may write there
    values = scratch_data_defaults(root)
    defaults = class_defaults()
    models = {"DatasetConfig": DatasetConfig, "SecurityConfig": SecurityConfig}
    for name in CONSTRUCTOR_PINNED:
        fields = values[name]
        original = models[name].__init__

        def _init(self, _original=original, _fields=fields, **data):
            for field, value in _fields.items():
                data.setdefault(field, value)
            _original(self, **data)

        monkeypatch.setattr(models[name], "__init__", _init)

    app_init = AppConfig.__init__

    def _app_init(self, _original=app_init, **data):
        for name in CONSTRUCTOR_PINNED:
            key = SECTIONS[name]
            given = data.get(key)
            if given is None or isinstance(given, Mapping):
                data[key] = {**values[name], **(given or {})}
        _original(self, **data)

    monkeypatch.setattr(AppConfig, "__init__", _app_init)

    _pin_config_loader(root, values, defaults, monkeypatch)
    _pin_overlay_consumers(values["RuntimeConfig"]["overlay_path"], defaults["RuntimeConfig"]["overlay_path"], monkeypatch)
    return values


def _pin_config_loader(
    root: Path, values: dict[str, dict[str, str]], defaults: dict[str, dict[str, str]], monkeypatch
) -> None:
    """Load the DEFAULT config path with the runtime leaves pointed at `root`.

    `load_config("config.yaml")` (the path `app.api.deps.get_config` uses) merges `config.example.yaml`, and that
    file NAMES the runtime defaults (`cache_dir: ./data/cache`), so no class-default pin can reach them: the file's
    value wins and resolves against the test's CWD. Two shapes are handled:

    - the cwd holds no `config.yaml`, so the load IS the tracked example (a checkout, or a decoy install dir): it
      reads a scratch copy of that example, with each leaf still at its declared default pointed at `root`, so nothing
      the cwd holds -- its `data/` and its runtime overlay, which `load_config` validates -- is read;
    - the cwd holds its own `config.yaml` (a test that wrote one): it is loaded in place, and only leaves a file left
      at their declared default are pointed at `root` afterwards, so a test's own paths and settings still win.

    An explicit path (a config the test wrote and named) is loaded untouched.
    """
    import app.config as config_module

    original = config_module.load_config

    def _load(path="config.yaml", _original=original, _root=root, _values=values):
        example = Path("config.example.yaml")
        if _UNPINNED_LOADS or str(path) != "config.yaml" or not example.is_file():
            return _original(path)
        if not Path("config.yaml").exists():
            # the load IS the tracked example (a checkout, or a decoy install dir): read the scratch copy of it
            # instead, so the cwd's own `data/` -- and its runtime overlay, which load_config validates -- is never
            # read. A path redirect, never a chdir: `get_config` is reached from request threads and a worker loop,
            # and the process working directory is shared state.
            scratch_example = _write_scratch_example(example, _root, _values, defaults)
            real_path = Path
            monkeypatch.setattr(
                config_module,
                "Path",
                lambda name, _real=real_path, _example=str(scratch_example): (
                    _real(_example) if str(name) == "config.example.yaml" else _real(name)
                ),
            )
        cfg = _original(path)
        _point_default_leaves_at_scratch(cfg, _values, defaults)
        return cfg

    # Patch the definition AND every module that already bound the name (`app.api.deps`, `app.cli`, ...): a
    # `from app.config import load_config` taken at import time keeps the original object.
    for module in [config_module, *list(sys.modules.values())]:
        if getattr(module, "load_config", None) is original:
            monkeypatch.setattr(module, "load_config", _load)


def _point_default_leaves_at_scratch(
    cfg, values: dict[str, dict[str, str]], defaults: dict[str, dict[str, str]]
) -> None:
    """Point every runtime leaf a config FILE left at its declared default at the scratch value.

    `_load_resolved_paths` (captured by `load_config`) follows the leaf it was resolved from: the overlay and the
    secret paths are resolved there, and `zarr_store`/`settings_memory` read the captured overlay path first, so a
    stale entry would keep reading the checkout even after the field is pointed at the scratch dir.
    """
    resolved = getattr(cfg, "_load_resolved_paths", None) or {}
    for model, fields in values.items():
        section = getattr(cfg, SECTIONS[model], None)
        if section is None:
            continue
        for field, value in fields.items():
            if str(getattr(section, field, None)) != defaults[model][field]:
                continue   # the file (or the test) named it: keep it
            setattr(section, field, value)
            if field in resolved:
                resolved[field] = value


def _pin_overlay_consumers(scratch_overlay: str, default_overlay: str, monkeypatch) -> None:
    """Point a config left at the overlay's declared default at the scratch overlay, where it is READ or WRITTEN.

    A config a test builds itself has no load-time paths, so `cfg.runtime.overlay_path` stays `./data/runtime-overlay.yaml`
    and resolved against the test's CWD: `zarr_store.max_gb` (live, on every pass) would apply a developer's overlay
    limit, and the memory PUT would write into the checkout. Both consumers get the same one rule; the field is
    pointed at the scratch value the first time either is called, so nothing else in the test sees a different value.
    """
    from app.api.routers import settings_memory
    from app.core import zarr_store

    def _point(cfg) -> None:
        if getattr(cfg, "_load_resolved_paths", None):
            return   # `load_config` already resolved every runtime path (the pin handled a default-path load)
        runtime = getattr(cfg, "runtime", None)
        if runtime is not None and str(getattr(runtime, "overlay_path", "")) == default_overlay:
            runtime.overlay_path = scratch_overlay

    read_overlay = zarr_store._overlay_path
    write_target = settings_memory._overlay_write_target

    def _overlay_path(cfg, _original=read_overlay):
        _point(cfg)
        return _original(cfg)

    def _write_target(cfg, _original=write_target):
        _point(cfg)
        return _original(cfg)

    monkeypatch.setattr(zarr_store, "_overlay_path", _overlay_path)
    monkeypatch.setattr(settings_memory, "_overlay_write_target", _write_target)


def _write_scratch_example(
    example: Path, root: Path, values: dict[str, dict[str, str]], defaults: dict[str, dict[str, str]]
) -> Path:
    """The tracked example, with each runtime leaf that still holds its declared default pointed at `root`.

    Written to a scratch name and moved into place, never in place: a reader of this file is a `load_config` running
    in another thread (`get_config` is reached from request threads), and an in-place write truncates before it fills,
    so a concurrent reader could `yaml.safe_load` a half-written document -- a ValidationError inside a route, which
    the app answers 500. A reader now sees either no file yet or a whole one.
    """
    import yaml

    target = root / "config.example.yaml"
    if target.is_file():
        return target   # one scratch dir per test: written once, read by every load of the test
    root.mkdir(parents=True, exist_ok=True)
    document = yaml.safe_load(example.read_text(encoding="utf-8")) or {}
    for model, fields in values.items():
        section = document.get(SECTIONS[model])
        if not isinstance(section, dict):
            section = {}
        for field, value in fields.items():
            if str(section.get(field)) == defaults[model][field]:
                section[field] = value
        document[SECTIONS[model]] = section
    scratch = target.with_name(f"{target.name}.{os.getpid()}-{threading.get_ident()}.tmp")
    scratch.write_text(yaml.safe_dump(document, sort_keys=False), encoding="utf-8")
    os.replace(scratch, target)   # atomic: a concurrent load reads the whole document or nothing
    return target


@contextlib.contextmanager
def the_deployer_config():
    """Let ONE `load_config("config.yaml")` read the deployer's own config, unpinned.

    A real-data run (`tests/conftest.load_operator_config_or_skip`) is about the operator's config and its dataset
    copy, so it must not be redirected into a scratch dir; every other test is.
    """
    global _UNPINNED_LOADS
    _UNPINNED_LOADS += 1
    try:
        yield
    finally:
        _UNPINNED_LOADS -= 1


def pin_child_runtime_data(scratch: str | Path) -> dict[str, dict[str, str]]:
    """A spawn-context child pins the same defaults into `scratch` AND works from it.

    Naming the defaults covers the paths listed in DATA_DEFAULT_LEAVES; making `scratch` the working directory
    covers every other CWD-relative runtime path (a profile store, anything added later), so none of them can resolve
    into the checkout. Returns the values for the config the child builds.
    """
    root = Path(scratch)
    root.mkdir(parents=True, exist_ok=True)
    os.chdir(root)
    return scratch_data_defaults(root)


def pin_child_credential_sources(scratch: str | Path) -> None:
    """A spawn-context child applies the credential-source isolation `tests/conftest.py`
    `_isolate_credential_sources` applies in-process.

    The fixture's env patches reach a spawned child through inherited `os.environ`, and `_CM_CACHE` is fresh per
    process, but its module-level patches do not: the child stubs the credential manager lookup, gives it an empty
    stand-in PowerShell file, and points the Docker secrets default under `scratch`.
    """
    from app.core import credmanager, secretstore

    root = Path(scratch)
    root.mkdir(parents=True, exist_ok=True)
    stand_in = root / "powershell.exe"
    stand_in.write_bytes(b"")
    secretstore.DOCKER_SECRETS_DIR_DEFAULT = str(root / "run-secrets")
    credmanager.resolve_named_secret = lambda names, *, powershell_path=None, timeout_s=5.0: None
    credmanager.resolve_powershell_path = lambda configured: (configured or "").strip() or str(stand_in)
