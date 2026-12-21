# SPDX-License-Identifier: Apache-2.0

"""A server bound to a network address confines adopt / select-folder to the browse and download roots, with one
refusal code that never says whether a path outside them exists. A local launch is unchanged."""

from __future__ import annotations

import pytest

from app.core import source_download_roots, versions
from tests.core.test_source_folder_paths import _make_zarr, env  # noqa: F401  (the shared fixture)

pytestmark = pytest.mark.register

BIND = source_download_roots.BIND_HOST_ENV


@pytest.fixture
def outside(env):  # noqa: F811
    return _make_zarr(env["tmp"] / "elsewhere" / "pixel.zarr")


def _code(call) -> str:
    with pytest.raises(versions.VersionRefused) as exc:
        call()
    return exc.value.code


@pytest.mark.parametrize("host, networked", [
    (None, False), ("127.0.0.1", False), ("localhost", False), ("::1", False), ("[::1]", False),
    ("0.0.0.0", True), ("::", True), ("192.168.1.20", True), ("lan-box", True),
])
def test_only_a_non_loopback_bind_counts_as_networked(monkeypatch, host, networked):
    if host is None:
        monkeypatch.delenv(BIND, raising=False)
    else:
        monkeypatch.setenv(BIND, host)
    assert source_download_roots.bound_to_network() is networked


def test_networked_adopt_and_select_refuse_a_folder_outside_the_roots_with_one_code(env, outside, monkeypatch):  # noqa: F811
    cfg = env["cfg"]
    monkeypatch.setenv(BIND, "0.0.0.0")
    missing = str(env["tmp"] / "no" / "such" / "place")
    codes = {
        _code(lambda: versions.adopt(cfg, "pixel_area", str(outside), link=False)),
        _code(lambda: versions.adopt(cfg, "pixel_area", missing, link=False)),
        _code(lambda: versions.select(cfg, "pixel_area", target="folder", path=str(outside))),
        _code(lambda: versions.select(cfg, "pixel_area", target="folder", path=missing)),
        _code(lambda: versions.validate_read_folder(str(outside), cfg)),
    }
    assert codes == {"folder_not_allowed"}


def test_networked_select_still_accepts_a_folder_under_a_browse_root(env, monkeypatch):  # noqa: F811
    cfg = env["cfg"]
    monkeypatch.setenv(BIND, "0.0.0.0")
    versions.select(cfg, "pixel_area", target="folder", path=str(env["browse"] / "gnw" / "pixel.area.zarr"))
    from app.core import sourceconfig

    source = sourceconfig.effective_source(cfg, "pixel_area")
    assert source.source_kind == "local" and source.location.endswith("pixel.area.zarr")


def test_networked_symlink_out_of_a_root_is_refused(env, outside, monkeypatch):  # noqa: F811
    cfg = env["cfg"]
    link = env["download"] / "escape"
    link.symlink_to(outside, target_is_directory=True)
    monkeypatch.setenv(BIND, "0.0.0.0")
    assert _code(lambda: versions.select(cfg, "pixel_area", target="folder", path=str(link))) == "folder_not_allowed"


def test_local_launch_still_accepts_a_folder_outside_the_roots(env, outside, monkeypatch):  # noqa: F811
    cfg = env["cfg"]
    monkeypatch.delenv(BIND, raising=False)
    assert versions.validate_read_folder(str(outside), cfg) == outside.resolve()
    assert _code(lambda: versions.select(cfg, "pixel_area", target="folder", path=str(outside.parent / "gone"))) == "folder_missing"
