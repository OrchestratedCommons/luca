# SPDX-License-Identifier: Apache-2.0
"""The one-command install scripts (scripts/install-luca.sh, scripts/install-luca.ps1).

- The bash test harness (tests/install/run_install_tests.sh: fake docker + local http server) passes.
- Both scripts run the container exactly as the user guide says: the name, port, volume and image of the
  documented `docker run` line are the constants of each script (no second, different definition).
- Each script has one download base URL constant.
- shellcheck finds nothing (when it is installed).
"""
from __future__ import annotations

import os
import re
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SH = ROOT / "scripts" / "install-luca.sh"
PS1 = ROOT / "scripts" / "install-luca.ps1"
GUIDE = ROOT / "docs" / "user-guide" / "01-install-and-start.md"
BASE_URL = "https://luca.orchestratedcommons.org"


def _documented_run() -> dict[str, str]:
    lines = [ln.strip() for ln in GUIDE.read_text(encoding="utf-8").splitlines() if ln.strip().startswith("docker run -d --name")]
    assert lines, "the user guide has no docker run line"
    assert len(set(lines)) == 1, f"the user guide has different docker run lines: {set(lines)}"
    tok = shlex.split(lines[0])
    ip, port, container_port = tok[tok.index("-p") + 1].split(":")
    volume, mount = tok[tok.index("-v") + 1].split(":")
    assert tok[:4] == ["docker", "run", "-d", "--name"] and container_port == "8000" and mount == "/data"
    return {"name": tok[4], "ip": ip, "port": port, "volume": volume, "image": tok[-1]}


def _sh_const(name: str) -> str:
    m = re.search(rf'^{name}="([^"]*)"$', SH.read_text(encoding="utf-8"), re.M)
    assert m, f"{name} not found in {SH.name}"
    return m.group(1)


def _ps_const(name: str) -> str:
    m = re.search(rf"^\${name} = '?([^'\n]*)'?$", PS1.read_text(encoding="utf-8"), re.M)
    assert m, f"${name} not found in {PS1.name}"
    return m.group(1)


def test_scripts_run_the_container_as_the_guide_says():
    doc = _documented_run()
    assert {"name": _sh_const("NAME"), "ip": _sh_const("HOST_IP_DEFAULT"), "port": _sh_const("PORT_DEFAULT"),
            "volume": _sh_const("VOLUME"), "image": _sh_const("IMAGE")} == doc
    assert {"name": _ps_const("Name"), "ip": _ps_const("HostIpDefault"), "port": _ps_const("PortDefault"),
            "volume": _ps_const("Volume"), "image": _ps_const("Image")} == doc
    # The order of the flags is the documented one (the harnesses check the composed command too).
    assert 'set -- run -d --name "$NAME"' in SH.read_text(encoding="utf-8")
    assert "@('run', '-d', '--name', $Name)" in PS1.read_text(encoding="utf-8")


def test_each_script_has_one_base_url_constant():
    assert _sh_const("LUCA_BASE_URL_DEFAULT") == BASE_URL
    assert _ps_const("LucaBaseUrlDefault") == BASE_URL
    for path in (SH, PS1):
        assert path.read_text(encoding="utf-8").count(BASE_URL) == 1, path.name


@pytest.mark.skipif(sys.platform == "win32" or not all(shutil.which(t) for t in ("bash", "curl", "sha256sum")),
                    reason="needs bash, curl and sha256sum")
def test_bash_harness_passes():
    proc = subprocess.run(["bash", str(ROOT / "tests" / "install" / "run_install_tests.sh")], capture_output=True,
                          text=True, timeout=600, env={**os.environ, "PYTHON": sys.executable})
    assert proc.returncode == 0, proc.stdout[-4000:] + proc.stderr[-2000:]
    assert "failed=0" in proc.stdout


@pytest.mark.skipif(not shutil.which("shellcheck"), reason="shellcheck is not installed")
def test_shellcheck_is_clean():
    proc = subprocess.run(["shellcheck", "-s", "bash", str(SH), str(ROOT / "tests" / "install" / "run_install_tests.sh")],
                          capture_output=True, text=True)
    assert proc.returncode == 0, proc.stdout
