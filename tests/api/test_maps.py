# SPDX-License-Identifier: Apache-2.0
import contextlib
import logging
import os
import pathlib
import shutil
import subprocess

import pytest
import yaml

from app.config import AppConfig, DatasetConfig, OutputConfig, MapsConfig
from app.api import schemas
from tests.fakekeys import GOOGLE_KEY_PREFIX

pytestmark = pytest.mark.register
FAKE_KEY = "FAKE-KEY-FOR-CONTROLS"
FAKE_SAT_KEY = "FAKE-SAT-KEY-FOR-CONTROLS"
SAT_TEMPLATE = "https://x/{z}/{x}/{y}.png?api_key=__APIKEY__"

# The satellite key resolves through the credential chain, not the yaml key, so `_client` supplies `satellite_key`
# as the chain's env tier (SATELLITE_TILES_API_KEY) for the test in progress.
_monkeypatch: pytest.MonkeyPatch | None = None


@pytest.fixture(autouse=True)
def _bind_monkeypatch(monkeypatch):
    global _monkeypatch
    _monkeypatch = monkeypatch
    yield
    _monkeypatch = None


def _client(
    maps_key,
    satellite_template: str | None = None,
    satellite_key: str | None = None,
    satellite_attr: str | None = None,
):
    from app.api import deps
    from app.api.main import create_app
    from fastapi.testclient import TestClient

    assert _monkeypatch is not None
    if satellite_key is None:
        _monkeypatch.delenv("SATELLITE_TILES_API_KEY", raising=False)
    else:
        _monkeypatch.setenv("SATELLITE_TILES_API_KEY", satellite_key)
    app = create_app()
    override = lambda: AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=MapsConfig(
            google_maps_js_api_key=maps_key,
            satellite_tiles_url_template=satellite_template,
            satellite_tiles_attribution=satellite_attr,
            google_auth_probe_enabled=False,
        ),
    )
    app.dependency_overrides[deps.get_config] = override
    return TestClient(app)


def test_configured_never_serves_key():
    client = _client(FAKE_KEY)
    resp = client.get("/api/maps/loader-config")
    assert resp.status_code == 200
    data = resp.json()
    assert data["configured"] is True
    assert data["key"] is None
    assert data["message"] is None
    assert FAKE_KEY not in resp.text


def test_unconfigured_clean_taxonomy():
    client = _client(None)
    resp = client.get("/api/maps/loader-config")
    assert resp.status_code == 200
    data = resp.json()
    assert data["configured"] is False
    assert data["key"] is None
    assert isinstance(data["message"], str) and len(data["message"]) > 0

    # Ensure no traceback and no populated key field in raw text
    assert "Traceback" not in resp.text
    assert '"key":"' not in resp.text


def test_blank_key_treated_unconfigured():
    client = _client("   ")
    resp = client.get("/api/maps/loader-config")
    assert resp.status_code == 200
    data = resp.json()
    assert data["configured"] is False
    assert data["key"] is None


def test_no_provider_key_in_loader_or_capabilities(monkeypatch):
    async def no_upstream_call():
        raise AssertionError("unexpected upstream call")

    monkeypatch.setattr("app.api.routers.basemap._get_upstream_client", no_upstream_call)

    client = _client(
        FAKE_KEY,
        satellite_template=SAT_TEMPLATE,
        satellite_key=FAKE_SAT_KEY,
        satellite_attr="© X",
    )

    loader = client.get("/api/maps/loader-config")
    caps = client.get("/api/basemap/capabilities")

    assert loader.status_code == 200
    assert loader.json()["key"] is None
    assert FAKE_KEY not in loader.text
    assert FAKE_SAT_KEY not in loader.text

    sat_loader = loader.json().get("satellite", {})
    tu_loader = sat_loader.get("tile_url") or ""
    assert FAKE_KEY not in tu_loader and FAKE_SAT_KEY not in tu_loader

    assert caps.status_code == 200
    assert FAKE_KEY not in caps.text
    assert FAKE_SAT_KEY not in caps.text
    sat_caps = caps.json().get("satellite", {})
    tu_caps = sat_caps.get("tile_url") or ""
    assert FAKE_KEY not in tu_caps and FAKE_SAT_KEY not in tu_caps


def test_config_field_default_none():
    cfg = AppConfig(datasets=DatasetConfig(uris={}))
    assert cfg.maps.google_maps_js_api_key is None
    assert cfg.maps.satellite_tiles_api_key is None


def test_example_yaml_no_real_key():
    example_path = pathlib.Path("config.example.yaml")
    assert example_path.exists()

    with open(example_path) as f:
        cfg_data = yaml.safe_load(f)

    assert "maps" in cfg_data
    assert cfg_data["maps"]["google_maps_js_api_key"] is None
    assert cfg_data["maps"]["satellite_tiles_api_key"] is None

    raw_text = example_path.read_text()
    assert GOOGLE_KEY_PREFIX not in raw_text
    assert FAKE_SAT_KEY not in raw_text


def test_no_key_in_server_logs_source_assertion():
    router_path = pathlib.Path("app/api/routers/maps.py")
    assert router_path.exists()
    src = router_path.read_text()
    in_docstring = False
    for line in src.splitlines():
        if '"""' in line:
            if line.count('"""') % 2 != 0:
                in_docstring = not in_docstring
            continue
        if in_docstring or line.strip().startswith("#"):
            continue
        assert "logger." not in line
        assert "logging" not in line
        assert "log." not in line


def test_logging_key_negative_control(caplog):
    logger = logging.getLogger("app.api.routers.maps")
    with caplog.at_level(logging.INFO):
        logger.info(f"Deliberately leak {FAKE_KEY} and {FAKE_SAT_KEY}")
    assert FAKE_KEY in caplog.text
    assert FAKE_SAT_KEY in caplog.text


def test_no_key_in_server_logs_positive(caplog):
    client = _client(
        FAKE_KEY,
        satellite_template=SAT_TEMPLATE,
        satellite_key=FAKE_SAT_KEY,
        satellite_attr="© X",
    )
    with caplog.at_level(logging.INFO):
        resp = client.get("/api/maps/loader-config")
        assert resp.status_code == 200
    assert FAKE_KEY not in caplog.text
    assert FAKE_SAT_KEY not in caplog.text


def test_composed_custody_chain(monkeypatch):
    """Configured keys are never served to the browser; source/example contain no literals."""
    async def no_upstream_call():
        raise AssertionError("unexpected upstream call")

    monkeypatch.setattr("app.api.routers.basemap._get_upstream_client", no_upstream_call)

    client = _client(
        FAKE_KEY,
        satellite_template=SAT_TEMPLATE,
        satellite_key=FAKE_SAT_KEY,
        satellite_attr="© X",
    )
    loader = client.get("/api/maps/loader-config")
    caps = client.get("/api/basemap/capabilities")
    assert loader.status_code == 200
    assert caps.status_code == 200

    assert loader.json()["key"] is None
    assert FAKE_KEY not in loader.text
    assert FAKE_SAT_KEY not in loader.text
    assert FAKE_KEY not in caps.text
    assert FAKE_SAT_KEY not in caps.text

    satellite_loader = loader.json().get("satellite", {})
    tile_url = satellite_loader.get("tile_url") or ""
    assert FAKE_KEY not in tile_url
    assert FAKE_SAT_KEY not in tile_url

    assert GOOGLE_KEY_PREFIX not in pathlib.Path("config.example.yaml").read_text()
    src = pathlib.Path("app/api/routers/maps.py").read_text()
    assert FAKE_KEY not in src
    assert FAKE_SAT_KEY not in src


def test_sat_configured_is_descriptor_only():
    client = _client(
        maps_key=None,
        satellite_template=SAT_TEMPLATE,
        satellite_key=FAKE_SAT_KEY,
        satellite_attr="© X",
    )
    resp = client.get("/api/maps/loader-config")
    assert resp.status_code == 200

    sat = resp.json()["satellite"]
    assert sat["configured"] is True
    assert sat["attribution"] == "© X"
    assert sat["tile_url"] is None
    assert FAKE_SAT_KEY not in resp.text


def test_sat_negative_control_format_collision_raises_keyerror():
    with pytest.raises(KeyError):
        SAT_TEMPLATE.format(key=FAKE_SAT_KEY)


def test_sat_unconfigured_unless_template_has_sentinel_and_key_and_attribution():
    client_missing_key = _client(
        None,
        satellite_template=SAT_TEMPLATE,
        satellite_key="   ",
        satellite_attr="© X",
    )
    r1 = client_missing_key.get("/api/maps/loader-config")
    assert r1.status_code == 200
    sat1 = r1.json()["satellite"]
    assert sat1["configured"] is False
    assert sat1["tile_url"] is None

    client_missing_template = _client(
        None,
        satellite_template="  ",
        satellite_key=FAKE_SAT_KEY,
        satellite_attr="© X",
    )
    r2 = client_missing_template.get("/api/maps/loader-config")
    assert r2.status_code == 200
    sat2 = r2.json()["satellite"]
    assert sat2["configured"] is False
    assert sat2["tile_url"] is None

    client_missing_sentinel = _client(
        None,
        satellite_template="https://x/{z}/{x}/{y}.png?api_key=INLINE",
        satellite_key=FAKE_SAT_KEY,
        satellite_attr="© X",
    )
    r3 = client_missing_sentinel.get("/api/maps/loader-config")
    assert r3.status_code == 200
    sat3 = r3.json()["satellite"]
    assert sat3["configured"] is False
    assert sat3["tile_url"] is None

    client_blank_attribution = _client(
        None,
        satellite_template=SAT_TEMPLATE,
        satellite_key=FAKE_SAT_KEY,
        satellite_attr="   ",
    )
    r4 = client_blank_attribution.get("/api/maps/loader-config")
    assert r4.status_code == 200
    sat4 = r4.json()["satellite"]
    assert sat4["configured"] is False
    assert sat4["tile_url"] is None


def test_schema_default_factory_no_shared_mutable_satellite_instance():
    a = schemas.MapsLoaderConfigResponse(configured=False, key=None, message=None)
    b = schemas.MapsLoaderConfigResponse(configured=False, key=None, message=None)
    assert a.satellite is not b.satellite


def _files_with_exact_string(root: pathlib.Path, needle: str) -> list[pathlib.Path]:
    hits: list[pathlib.Path] = []
    for p in root.rglob("*"):
        if not p.is_file():
            continue
        try:
            text = p.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if needle in text:
            hits.append(p)
    return hits


# -----------------------------------------------------------------------------------------------------------
# Web build check: the test runs the real web build. The toolchain is resolved BEFORE the build from exactly two
# named sources, so a missing toolchain is never a skip (a skip reads as a pass) and a real build error whose text
# happens to contain "not found" cannot be misread as a missing toolchain.
# -----------------------------------------------------------------------------------------------------------
WEB_NODE_MODULES_ENV = "LUC_ANALYTICS_WEB_NODE_MODULES"
_WEB_BUILD_CMD = ("npm", "run", "build")


def _has_web_toolchain(node_modules: pathlib.Path) -> bool:
    """A source counts as resolved only when it carries the `tsc` and `vite` executables."""
    return all(os.access(node_modules / ".bin" / exe, os.X_OK) for exe in ("tsc", "vite"))


def _resolve_web_node_modules(
    web_dir: pathlib.Path, env: dict
) -> tuple[pathlib.Path, str] | None:
    """Resolve the web build toolchain from exactly two named sources, in order:
    (1) `web/node_modules` already present in the tree (developer checkout, CI after `npm ci`);
    (2) `$LUC_ANALYTICS_WEB_NODE_MODULES`, naming an installed `web/node_modules` directory (an
        installed tree supplied by the build environment). Returns `(path, source)` or `None`; never a skip.
    """
    in_tree = web_dir / "node_modules"
    if _has_web_toolchain(in_tree):
        return in_tree, "in_tree"
    from_env = (env.get(WEB_NODE_MODULES_ENV) or "").strip()
    if from_env:
        candidate = pathlib.Path(from_env)
        if _has_web_toolchain(candidate):
            return candidate, "from_env"
    return None


def _toolchain_unresolved_message(web_dir: pathlib.Path, env: dict) -> str:
    """Names BOTH places the resolver looked, so a log says which one to fix."""
    in_tree = web_dir / "node_modules"
    from_env = (env.get(WEB_NODE_MODULES_ENV) or "").strip() or "<unset>"
    return (
        "web_toolchain_unresolved: no web build toolchain (tsc + vite) found; looked in "
        f"(1) in-tree {in_tree} and "
        f"(2) ${WEB_NODE_MODULES_ENV}={from_env}"
    )


@contextlib.contextmanager
def _linked_node_modules(web_dir: pathlib.Path, src: pathlib.Path):
    """Link `src` in as `web/node_modules` for the build exactly as a deployment build does (the
    installed tree is symlinked in, `npm ci` is never run). Removal is UNCONDITIONAL (finally): a failed or
    raising build must not leave the link behind to satisfy source (1) on the next run and dirty the tree.
    """
    link = web_dir / "node_modules"
    os.symlink(src, link)
    try:
        yield link
    finally:
        if os.path.islink(link):
            os.unlink(link)
        elif os.path.isdir(link):
            shutil.rmtree(link)


def _run_web_build(
    web_dir: pathlib.Path,
    env: dict,
    node_modules: pathlib.Path | None,
    cmd: tuple[str, ...] | list[str] | None = None,
) -> subprocess.CompletedProcess:
    """The ONE place in this file that runs the web build (default `npm run build` = `tsc -b && vite build`).
    When the resolved toolchain is not the tree's own `web/node_modules`, it is linked in for the build and
    removed unconditionally afterwards (see `_linked_node_modules`).
    """
    argv = list(cmd) if cmd is not None else list(_WEB_BUILD_CMD)
    in_tree = web_dir / "node_modules"
    link = (
        node_modules is not None
        and os.path.realpath(node_modules) != os.path.realpath(in_tree)
        and not os.path.exists(in_tree)
    )
    if not link:
        return subprocess.run(argv, cwd=web_dir, env=env, capture_output=True, text=True)
    with _linked_node_modules(web_dir, pathlib.Path(node_modules)):
        return subprocess.run(argv, cwd=web_dir, env=env, capture_output=True, text=True)


def _build_error_lines(combined: str) -> str:
    """Carry the tsc/vite error lines; fall back to the tail when no line is tagged `error`."""
    lines = [ln for ln in combined.splitlines() if "error" in ln.lower()]
    return "\n".join(lines[-80:]) if lines else combined[-4000:]


def _web_build_failed_message(build: subprocess.CompletedProcess) -> str:
    combined = (build.stdout or "") + "\n" + (build.stderr or "")
    return (
        f"web_build_failed: `npm run build` (tsc -b && vite build) exited {build.returncode}\n"
        "NOTE: the toolchain here is the deploy's node_modules_from (main's installed tree, linked in as the "
        "deploy links it), so a PR that adds or bumps a web dependency fails here until node_modules_from on "
        "main is refreshed — an expected refusal, not a repo defect.\n"
        f"{_build_error_lines(combined)}"
    )


def _fake_toolchain(node_modules: pathlib.Path) -> pathlib.Path:
    """Synthetic installed `node_modules` carrying the two executables the resolver requires."""
    (node_modules / ".bin").mkdir(parents=True, exist_ok=True)
    for exe in ("tsc", "vite"):
        p = node_modules / ".bin" / exe
        p.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        p.chmod(0o755)
    return node_modules


def test_no_key_literal_in_source_or_built_bundle_real_build(tmp_path: pathlib.Path):
    sentinel = "SAT-KEY-TEST-DO-NOT-SHIP"

    # Negative control (proof detector is real, not tautological): scanner must fire on a known leak.
    leak_fixture = tmp_path / "leak-fixture.txt"
    leak_fixture.write_text(f"intentional leak {sentinel}", encoding="utf-8")
    neg_hits = _files_with_exact_string(tmp_path, sentinel)
    assert leak_fixture in neg_hits

    # Build actual web bundle with a known sentinel value injected via build env. The toolchain decision is made
    # by the probe below, before the build: a missing toolchain FAILS (never skips) and a build error can no
    # longer be read as a missing toolchain.
    web_dir = pathlib.Path("web")
    env = dict(os.environ)
    env["SATKEY_TEST_SENTINEL"] = sentinel
    env["VITE_SATKEY_TEST_SENTINEL"] = sentinel

    resolved = _resolve_web_node_modules(web_dir, env)
    if resolved is None:
        pytest.fail(_toolchain_unresolved_message(web_dir, env))
    build = _run_web_build(web_dir, env, resolved[0])
    if build.returncode != 0:
        pytest.fail(_web_build_failed_message(build))

    src_hits = _files_with_exact_string(web_dir / "src", sentinel)
    assert src_hits == [], f"Sentinel key literal leaked into source tree: {src_hits}"

    dist_dir = web_dir / "dist"
    assert dist_dir.exists(), "web/dist missing after successful build"
    dist_hits = _files_with_exact_string(dist_dir, sentinel)
    assert dist_hits == [], f"Sentinel key literal leaked into built bundle: {dist_hits}"


# --- one outcome test per named resolver/build outcome -------------------------------


def test_web_toolchain_resolves_in_tree(tmp_path: pathlib.Path):
    web = tmp_path / "web"
    _fake_toolchain(web / "node_modules")
    env = {WEB_NODE_MODULES_ENV: str(tmp_path / "ignored" / "node_modules")}

    resolved = _resolve_web_node_modules(web, env)

    assert resolved is not None, "in-tree toolchain must resolve"
    assert resolved == (web / "node_modules", "in_tree"), "source (1) wins over the env source"


def test_web_toolchain_resolves_from_env_and_unlinks(tmp_path: pathlib.Path):
    web = tmp_path / "web"
    web.mkdir()
    deploy_nm = _fake_toolchain(tmp_path / "deploy" / "node_modules")
    env = {WEB_NODE_MODULES_ENV: str(deploy_nm)}

    resolved = _resolve_web_node_modules(web, env)
    assert resolved == (deploy_nm, "from_env"), "source (2) resolves when the tree has no toolchain"

    # The build runner links the env toolchain in for the build (as a deployment build does) and removes it afterwards.
    build = _run_web_build(web, env, resolved[0], cmd=["bash", "-c", "test -x node_modules/.bin/tsc"])
    assert build.returncode == 0, "the linked toolchain must be visible to the build"
    assert not os.path.lexists(web / "node_modules"), "the link must be removed after a passing build"

    # Removal is unconditional — a raising build must not leave the link behind either.
    with pytest.raises(FileNotFoundError):
        _run_web_build(web, env, resolved[0], cmd=["/nonexistent/web-build-binary-xyz"])
    assert not os.path.lexists(web / "node_modules"), "the link must be removed when the build raises"


def test_web_toolchain_unresolved_when_env_unset(tmp_path: pathlib.Path):
    web = tmp_path / "web"
    web.mkdir()

    assert _resolve_web_node_modules(web, {}) is None

    message = _toolchain_unresolved_message(web, {})
    assert message.startswith("web_toolchain_unresolved:")
    assert str(web / "node_modules") in message, "the message names the in-tree place it looked"
    assert WEB_NODE_MODULES_ENV in message, "the message names the env place it looked"


def test_web_toolchain_unresolved_when_env_path_lacks_toolchain(tmp_path: pathlib.Path):
    web = tmp_path / "web"
    web.mkdir()
    not_a_toolchain = tmp_path / "not-a-toolchain" / "node_modules"
    not_a_toolchain.mkdir(parents=True)
    env = {WEB_NODE_MODULES_ENV: str(not_a_toolchain)}

    assert _resolve_web_node_modules(web, env) is None, "a directory without tsc/vite is not a resolved source"

    message = _toolchain_unresolved_message(web, env)
    assert message.startswith("web_toolchain_unresolved:")
    assert str(not_a_toolchain) in message


def test_web_build_failure_is_named_web_build_failed(tmp_path: pathlib.Path):
    web = tmp_path / "web"
    web.mkdir()
    deploy_nm = _fake_toolchain(tmp_path / "deploy" / "node_modules")
    env = {WEB_NODE_MODULES_ENV: str(deploy_nm)}

    build = _run_web_build(
        web,
        env,
        deploy_nm,
        cmd=[
            "bash",
            "-c",
            "echo \"src/components/AlertsTab.scope.test.tsx(1,1): error TS6133: 'useMemo' is declared "
            "but its value is never read.\" >&2; exit 2",
        ],
    )

    assert build.returncode != 0
    message = _web_build_failed_message(build)
    assert message.startswith("web_build_failed:")
    assert "error TS6133" in message, "the tsc/vite error lines are carried in the message"
    assert not os.path.lexists(web / "node_modules"), "a failing build still removes the linked toolchain"
