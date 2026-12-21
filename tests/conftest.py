# SPDX-License-Identifier: Apache-2.0
import os
import pathlib
import shutil

import pytest
from app import config_datasets
from app.results.seed import seed_synthetic

# One fixture manifest per suite: the second (GHG) manifest is off unless a test turns it on
# (tests/core/test_upstream_extra_manifest.py covers it).
SHIPPED_EXTRA_MANIFESTS = list(config_datasets.DEFAULT_EXTRA_MANIFESTS)
config_datasets.DEFAULT_EXTRA_MANIFESTS = []


@pytest.fixture(autouse=True)
def _clear_config_and_tile_cache():
    from app.api import deps
    from app.api.routers.basemap import reset_tile_cache

    deps.get_config.cache_clear()
    reset_tile_cache()


# The credential chain reads env, Docker secrets and the OS credential manager. A test must never read the host's real
# ones: every test starts with the chain's env names cleared, an empty Docker-secret dir, a null credential manager and
# a scratch state dir. A test that exercises a tier sets it explicitly (monkeypatch runs after this fixture, so its
# patches win).
_CHAIN_ENV_NAMES = (
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_PROFILE",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
    "LUC_ANALYTICS_SECRET_KEY",
    "LUC_ANALYTICS_STATE_DIR",
    "LUC_ANALYTICS_SOURCE_S3_KEY",
    "LUC_ANALYTICS_SOURCE_HTTPS_AUTH",
    "PLANET_API_KEY",
    "GOOGLE_MAPS_API_KEY",
    "CDSE_INSTANCE_ID",
    "SATELLITE_TILES_API_KEY",
    "LIGHT_TILES_API_KEY",
)


@pytest.fixture(autouse=True)
def _isolate_credential_sources(request, monkeypatch, tmp_path_factory):
    from app.core import secretstore

    for name in _CHAIN_ENV_NAMES:
        monkeypatch.delenv(name, raising=False)
    scratch = tmp_path_factory.mktemp("n1-cred-isolation")
    monkeypatch.setattr(secretstore, "DOCKER_SECRETS_DIR_DEFAULT", str(scratch / "run-secrets"), raising=False)
    monkeypatch.setenv("LUC_ANALYTICS_STATE_DIR", str(scratch / "state"))
    monkeypatch.setenv("AWS_SHARED_CREDENTIALS_FILE", str(scratch / "no-credentials"))
    monkeypatch.setenv("AWS_CONFIG_FILE", str(scratch / "no-config"))
    monkeypatch.setattr(secretstore, "_CM_CACHE", {}, raising=False)  # no credential-manager read outlives a test
    if request.node.module.__name__.rsplit(".", 1)[-1] not in ("test_credmanager", "test_masterkey_os_real_read"):
        monkeypatch.setattr(
            "app.core.secretstore.credmanager.resolve_named_secret",
            lambda names, *, powershell_path=None, timeout_s=5.0: None,
        )
        # The credential manager counts as present only when PowerShell exists on disk, which a Linux runner or a
        # container lacks. Every test starts on the same host, PowerShell present (an empty stand-in file that is
        # never run: resolve_named_secret is the null fake above), so a result never depends on the machine. A
        # configured path is still honored; a test of a host without PowerShell patches resolve_powershell_path to
        # None itself, and its patch wins. The real lookup is tested in test_credmanager.py, exempt above.
        stand_in = scratch / "powershell.exe"
        stand_in.write_bytes(b"")
        monkeypatch.setattr(
            "app.core.credmanager.resolve_powershell_path",
            lambda configured: (configured or "").strip() or str(stand_in),
        )


# Every path the config defaults to inside the runtime `data/` folder is CWD-relative (datasets.root,
# datasets.source_store_path, datasets.cache_dir, security.secret_store_dir, security.secret_key_file), so a test that
# builds a config without naming them reads the checkout's own data/ -- a developer's encrypted store belonging to a
# DIFFERENT master key, or a source store naming another bucket. `tests/runtime_data_paths.py` holds the list and the
# rule; this fixture applies it per test, into that test's own scratch data dir: no test can read or write a real
# `data/`, and no test inherits a real master key. A test that names a path keeps it (the injection only fills what was
# not given). The generated master key's state dir is NOT injected: `_isolate_credential_sources` already sets
# LUC_ANALYTICS_STATE_DIR to a scratch dir, and a SecurityConfig with state_dir=None (its real default) resolves through
# that env, which child processes inherit too. Overriding state_dir here would desync a parent's config from the state
# dir a spawned child resolves.
@pytest.fixture(autouse=True)
def _isolate_runtime_data_dir(monkeypatch, tmp_path_factory):
    """No test resolves the checkout's real runtime `data/` folder (see tests/runtime_data_paths.py).

    A spawn-context child runs no fixture: a worker that builds a config in a child pins the same defaults with
    `tests.runtime_data_paths.pin_child_runtime_data`.
    """
    from tests.runtime_data_paths import pin_runtime_data_dir

    pin_runtime_data_dir(tmp_path_factory.mktemp("n1-data-isolation"), monkeypatch)


@pytest.fixture(autouse=True)
def _no_real_aws_location_leg(request, monkeypatch):
    """Test connection lists the store root (awscheck.check_location) before the zarr open. Probe suites that mock
    `xr.open_zarr` over made-up s3:// URIs would otherwise reach AWS; here the listing answers "ok" without a request.
    Suites that use real s3fs against tests/fakes3.py, or a stubbed filesystem, opt out."""
    if request.node.module.__name__.rsplit(".", 1)[-1] in ("test_dataset_source_core", "test_requester_pays_probe"):
        return
    monkeypatch.setattr(
        "app.core.awscheck.check_location",
        lambda location, storage_options: {"ok": True, "outcome": "ok", "detail_code": "ok", "aws_error_code": None, "bucket_region": None,
                                           "request_payer_sent": storage_options.get("requester_pays") is True},
    )


@pytest.fixture(scope="session")
def _demo_db_template(tmp_path_factory):
    """The seeded demo DB, built once per session: seeding takes seconds and every client test needs one."""
    db = tmp_path_factory.mktemp("demo-db-template") / "test.duckdb"
    seed_synthetic(str(db), list_id="demo-001", n=20)
    return db


@pytest.fixture
def demo_db(tmp_path, _demo_db_template):
    """A private copy of the seeded demo DB per test, so a test that writes never affects another."""
    db = tmp_path / "test.duckdb"
    shutil.copyfile(_demo_db_template, db)
    return str(db)

@pytest.fixture
def client(demo_db, monkeypatch):
    from app.api import deps
    from app.config import AppConfig, DatasetConfig, OutputConfig
    from app.api.main import create_app
    from fastapi.testclient import TestClient
    monkeypatch.setattr(
        deps,
        "get_config",
        lambda: AppConfig(
            datasets=DatasetConfig(uris={}),
            output=OutputConfig(duckdb_path=demo_db),
        ),
    )
    return TestClient(create_app())

@pytest.fixture
def empty_db_client(tmp_path, monkeypatch):
    """DB path that does NOT exist -> exercises the 503 path."""
    from app.api import deps
    from app.config import AppConfig, DatasetConfig, OutputConfig
    from app.api.main import create_app
    from fastapi.testclient import TestClient
    missing = str(tmp_path / "nope.duckdb")
    monkeypatch.setattr(
        deps,
        "get_config",
        lambda: AppConfig(
            datasets=DatasetConfig(uris={}),
            output=OutputConfig(duckdb_path=missing),
        ),
    )
    return TestClient(create_app())


# Optional real-data runs: LUC_ANALYTICS_TEST_DATA_ROOT names a local copy of the dataset folders (v5/..., v2/...)
# with a TestPolygons/ folder of location lists. Tests that need it skip when it is absent.
TEST_DATA_ROOT = os.environ.get("LUC_ANALYTICS_TEST_DATA_ROOT", "/nonexistent-test-data")
DATA = pathlib.Path(TEST_DATA_ROOT) / "TestPolygons"

@pytest.fixture(scope="session")
def cfg(tmp_path_factory):
    import yaml
    from app.config import load_config
    base = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    base["datasets"]["root"] = TEST_DATA_ROOT   # a real local copy, when supplied
    p = tmp_path_factory.mktemp("cfg") / "config.session.yaml"
    p.write_text(yaml.safe_dump(base))
    return load_config(str(p))                                 # non-default path → STRICT branch (no overlay)

@pytest.fixture(scope="session")
def datasets(cfg):
    from app.core.datasets import open_datasets
    return open_datasets(cfg)


def load_operator_config_or_skip():
    """The deployer's config.yaml, or skip.

    `load_config("config.yaml")` falls back to config.example.yaml when the (untracked)
    deployer config is absent, and does so SILENTLY -- so a test that needs the deployer's
    real dataset/results mapping otherwise runs against example paths it never meant to
    read and fails for a reason unrelated to its subject. Tests whose precondition is the
    deployer config must go through this helper, not bare load_config().
    """
    from app.config import load_config
    from tests.runtime_data_paths import the_deployer_config

    if not pathlib.Path("config.yaml").exists():
        pytest.skip("operator config.yaml not present "
                    "(load_config would silently fall back to config.example.yaml)")
    with the_deployer_config():   # a real-data run is about the deployer's config, so the test pin must not redirect it
        return load_config("config.yaml")


@pytest.fixture(autouse=True)
def _no_real_os_master_key_store(monkeypatch):
    """The master key's OS store (e.g. Windows Credential Manager via PowerShell) is never reached by a test: it starts
    unavailable, so a test that exercises it installs its own fake with masterkey_os.set_backend."""
    from app.core import masterkey_os

    class _Unavailable:
        def available(self, cfg):
            return False

    monkeypatch.setenv(masterkey_os.OS_STORE_OFF_ENV, "off")  # child processes inherit it
    masterkey_os.set_backend(_Unavailable())
    yield
    masterkey_os.set_backend(masterkey_os.WindowsCredentialStore())


def _masterkey_cfg(tmp_path: pathlib.Path):
    """An AppConfig whose key file, credential store, Docker secrets and state all live under `tmp_path`, with the
    credential-manager caches off, so a master-key test sees only what it sets up."""
    from app.config import AppConfig, DatasetConfig, SecurityConfig

    return AppConfig(
        datasets=DatasetConfig(root="s3://b/p", uris={}, source_store_path=str(tmp_path / "state" / "sc.json")),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "legacy" / "secret.key"),
            secret_store_dir=str(tmp_path / "state" / "secrets.d"),
            docker_secrets_dir=str(tmp_path / "run-secrets"),
            state_dir=str(tmp_path / "state"),
            cred_resolver_cache_s=0,
            cred_resolver_success_cache_s=0,
        ),
    )


@pytest.fixture
def masterkey_cfg():
    """The shared master-key test config: `masterkey_cfg(tmp_path)` -> AppConfig (see `_masterkey_cfg`)."""
    return _masterkey_cfg


@pytest.fixture(autouse=True)
def _restore_masterkey_backend():
    """Tests swap the OS credential-store backend (`masterkey_os.set_backend`); put the previous one back."""
    from app.core import masterkey_os

    previous = masterkey_os._backend
    yield
    masterkey_os.set_backend(previous)
