# SPDX-License-Identifier: Apache-2.0
"""The SERVER arm of the six render-band checks, the check-6 rows, the discrimination fixture, the
check-2a refusals, the PY + YAML single-declaration census arms with their controls and the perturbation control,
the server-side join, and the /api/meta pass-through.

The client arms live in web/src/lib/renderBands*.test.ts*; the one-driver test lives in
tests/test_api_render.py::test_grid_band_drives_resolution_not_budget.
"""
import pathlib
import re
import subprocess

import pytest
import yaml
from pydantic import ValidationError

from app.config import (
    PROJECTION_M_PER_PX_Z0_DEFAULT,
    RENDER_BAND_DEFAULTS,
    SUPPORTED_ZOOM_DOMAIN,
    RenderBand,
    UiConfig,
)


def _bands(rows: list[dict]) -> list[RenderBand]:
    return [RenderBand(**r) for r in rows]


def _shipped():
    return _bands(RENDER_BAND_DEFAULTS)


# The SEVEN-row fixture, fine-first:
#   band 0: z16-22 agg 1 · band 1: z13-15 agg 8 · band 2: z12 agg 16 ·
#   band 3: z9-11 agg 125 · band 4: z6-8 agg 960 · band 5: z3-5 agg 7500 ·
#   band 6: z0-2 agg 60000
SHIPPED_ROWS = [
    {"zoom_min": 16, "zoom_max": 22, "agg": 1, "cell_px": 4},
    {"zoom_min": 13, "zoom_max": 15, "agg": 8, "cell_px": 4},
    {"zoom_min": 12, "zoom_max": 12, "agg": 16, "cell_px": 4},
    {"zoom_min": 9, "zoom_max": 11, "agg": 125, "cell_px": 4},
    {"zoom_min": 6, "zoom_max": 8, "agg": 960, "cell_px": 4},
    {"zoom_min": 3, "zoom_max": 5, "agg": 7500, "cell_px": 4},
    {"zoom_min": 0, "zoom_max": 2, "agg": 60000, "cell_px": 4},
]


def _msg(exc: ValidationError) -> str:
    return "; ".join(e["msg"] for e in exc.errors())


# ─────────────────────────────────────────────────────────────────────────────────
# THE SIX CHECKS ON THE SERVER ARM
# ─────────────────────────────────────────────────────────────────────────────────
class TestServerChecks:
    def test_check1_cell_px_below_one_red(self):
        rows = [{**SHIPPED_ROWS[0], "cell_px": 0}, *SHIPPED_ROWS[1:]]
        with pytest.raises(ValidationError, match="cell_px must be >= 1"):
            UiConfig(render_bands=_bands(rows))

    def test_check2a_non_integer_bound_red(self):
        # a non-integer bound must be REFUSED naming limb (2a).
        rows = [{**SHIPPED_ROWS[3], "zoom_max": 7.5}, *SHIPPED_ROWS[:3]]
        with pytest.raises(ValidationError, match=r"check 2a"):
            UiConfig(render_bands=_bands(rows))

    def test_check2a_out_of_domain_bound_red(self):
        # a bound outside SUPPORTED_ZOOM_DOMAIN must be REFUSED naming limb (2a).
        rows = [{**SHIPPED_ROWS[0], "zoom_max": 25}, *SHIPPED_ROWS[1:]]
        with pytest.raises(ValidationError, match=r"check 2a"):
            UiConfig(render_bands=_bands(rows))

    def test_check2a_unordered_bounds_red(self):
        rows = [{"zoom_min": 8, "zoom_max": 7, "agg": 256, "cell_px": 4}, *SHIPPED_ROWS[:1], *SHIPPED_ROWS[2:]]
        with pytest.raises(ValidationError, match=r"zoom_min must be <= zoom_max"):
            UiConfig(render_bands=_bands(rows))

    def test_check2b_gap_red(self):
        # Removing the z12 band leaves integer zoom 12 with no band — a coverage gap.
        rows = [*SHIPPED_ROWS[:2], *SHIPPED_ROWS[3:]]
        with pytest.raises(ValidationError, match=r"check 2b"):
            UiConfig(render_bands=_bands(rows))

    def test_check3a_not_power_of_coarsen_step_red(self):
        # Discrimination fixture: passes relative nesting (3b, ratios 3/3/3) but
        # MUST FAIL naming predicate (3a): an agg of 3 has NO chain in the pyramid.
        rows = [
            {"zoom_min": 14, "zoom_max": 22, "agg": 3, "cell_px": 4},
            {"zoom_min": 11, "zoom_max": 13, "agg": 9, "cell_px": 4},
            {"zoom_min": 8, "zoom_max": 10, "agg": 27, "cell_px": 4},
            {"zoom_min": 0, "zoom_max": 7, "agg": 81, "cell_px": 4},
        ]
        with pytest.raises(ValidationError, match=r"check 3a"):
            UiConfig(render_bands=_bands(rows))

    def test_check3a_divides_gcd_discriminates_256_red(self):
        # The 256 invalid case on the PY arm: 256 is
        # a POWER of the step (a power-of-step predicate would ACCEPT it) but does NOT divide the
        # native-grid gcd (1,800,000 % 256 = 64), the single value on which the two
        # predicates visibly disagree. The refusal proves the divisor predicate
        # discriminates.
        rows = [
            {"zoom_min": 11, "zoom_max": 22, "agg": 256, "cell_px": 4},
            {"zoom_min": 0, "zoom_max": 10, "agg": 60000, "cell_px": 4},
        ]
        with pytest.raises(ValidationError, match=r"does not divide"):
            UiConfig(render_bands=_bands(rows))

    def test_check3a_divides_gcd_accepts_125_green(self):
        # The 125 valid case on the PY arm: 125
        # is a shipped factor that is NOT a power of the step (a power-of-step predicate would have
        # REFUSED it) but divides 1,800,000 (1,800,000 % 125 = 0). Both the 256 refusal above
        # and the 125 acceptance here are required: a predicate that accepts everything scores
        # the same on a green-only test. Bands keep their derived footprint >= cell_px
        # (check 6).
        rows = [
            {"zoom_min": 11, "zoom_max": 22, "agg": 125, "cell_px": 4},
            {"zoom_min": 0, "zoom_max": 10, "agg": 60000, "cell_px": 4},
        ]
        UiConfig(render_bands=_bands(rows))

    def test_check3b_retired_shipped_table_loads(self):
        # The SEVEN shipped rows are NOT consecutively
        # nesting (125%16=13, 960%125=85, 7500%960=780), so the old consecutive-nesting
        # check 3b no longer applies: the shipped table LOADS under divides-the-gcd.
        UiConfig(render_bands=_shipped())

    def test_check4_non_numeric_red(self):
        with pytest.raises(ValidationError):
            UiConfig(render_bands=[{**SHIPPED_ROWS[0], "agg": "abc"}, *SHIPPED_ROWS[1:]])

    def test_check5_negative_hysteresis_red(self):
        with pytest.raises(ValidationError, match=r"check 5"):
            UiConfig(render_bands=_shipped(), hysteresis_zoom=-1.0)


# ─────────────────────────────────────────────────────────────────────────────────
# CHECK 6 HAS ITS OWN PROVEN FAILING CASE ON THE SERVER ARM
# ─────────────────────────────────────────────────────────────────────────────────
class TestServerCheck6:
    def test_valid_red_named_superseded_table_all_four_bands(self):
        # The superseded [1, 4, 16, 64] table must FAIL on check 6 naming ALL FOUR
        # offending bands and both numbers per band (1.165 / 0.583 / 0.291 / 0.005).
        rows = [
            {"zoom_min": 14, "zoom_max": 22, "agg": 1, "cell_px": 4},
            {"zoom_min": 11, "zoom_max": 13, "agg": 4, "cell_px": 4},
            {"zoom_min": 8, "zoom_max": 10, "agg": 16, "cell_px": 4},
            {"zoom_min": 0, "zoom_max": 7, "agg": 64, "cell_px": 4},
        ]
        with pytest.raises(ValidationError, match=r"check 6") as exc:
            UiConfig(render_bands=_bands(rows))
        msg = _msg(exc.value)
        # FOUR, NOT THREE — every band named with BOTH numbers.
        assert "band 14-22: derived footprint 1.1651" in msg
        assert "band 11-13: derived footprint 0.5825" in msg
        assert "band 8-10: derived footprint 0.2913" in msg
        assert "band 0-7: derived footprint 0.0046" in msg

    def test_valid_red_minimal_band3_lowered(self):
        # Shipped table with band 6 (z0–2) agg 60000 → 7500 (still gcd-dividing): derived
        # at z0 = 0.53 px < 4 → check 6 fires, while checks 1-5 all pass (discrimination).
        rows = [
            {**SHIPPED_ROWS[0]}, {**SHIPPED_ROWS[1]}, {**SHIPPED_ROWS[2]},
            {**SHIPPED_ROWS[3]}, {**SHIPPED_ROWS[4]}, {**SHIPPED_ROWS[5]},
            {**SHIPPED_ROWS[6], "agg": 7500},
        ]
        with pytest.raises(ValidationError, match=r"check 6") as exc:
            UiConfig(render_bands=_bands(rows))
        assert "band 0-2" in _msg(exc.value)
        # Discrimination: only check 6 fires — checks 1-5 all pass on this table.
        assert "check 2" not in _msg(exc.value)
        assert "check 3" not in _msg(exc.value)
        assert "check 4" not in _msg(exc.value)
        assert "check 5" not in _msg(exc.value)

    def test_valid_green_shipped_table(self):
        UiConfig(render_bands=_shipped(), hysteresis_zoom=0.5, projection_m_per_px_z0=156543.03)

    def test_positive_control_perturbed_projection(self):
        # Perturb projection so band 6 (z0–2) falls below its cell_px — MUST FAIL. Proves the
        # validator READS the config value rather than an inlined constant.
        with pytest.raises(ValidationError, match=r"check 6") as exc:
            UiConfig(render_bands=_shipped(), projection_m_per_px_z0=200000.0)
        assert "band 0-2" in _msg(exc.value)


# ─────────────────────────────────────────────────────────────────────────────────
# THE SINGLE-DECLARATION CENSUS: PY + YAML ARMS, CONTROLS, PERTURBATION
# ─────────────────────────────────────────────────────────────────────────────────
def _grep_count(pattern: str, path_glob: str, repo_root: str) -> int:
    """Count non-test, non-archive lines matching `pattern` under `path_glob`."""
    out = subprocess.run(
        ["grep", "-rnE", pattern, path_glob, "--include=*.py"],
        cwd=repo_root,
        capture_output=True,
        text=True,
    )
    if out.returncode not in (0, 1):
        raise RuntimeError(f"grep failed: {out.stderr}")
    lines = [ln for ln in out.stdout.splitlines() if "/test" not in ln and "/archive/" not in ln]
    return len(lines)


class TestCensusArms:
    @pytest.fixture(scope="class")
    def repo_root(self):
        # tests run from the repo root (pyproject.toml lives there).
        return pathlib.Path.cwd()

    def _py_decl_count(self, pattern: str, repo_root: pathlib.Path) -> int:
        return _grep_count(pattern, "app", str(repo_root))

    def test_py_projection_exactly_one(self, repo_root):
        # PY arm: exactly ONE declaration in app/ (UiConfig default).
        assert (
            self._py_decl_count(
                r"PROJECTION_M_PER_PX_Z0_DEFAULT\s*:\s*float\s*=\s*156543\.03", repo_root
            )
            == 1
        )
        # POSITIVE CONTROL (same invocation, same population): a known token must match.
        assert self._py_decl_count(r"RENDER_BAND_DEFAULTS", repo_root) >= 1
        # NEGATIVE CONTROL: a token that must never appear.
        assert self._py_decl_count(r"ZZZ_MUST_BE_ZERO", repo_root) == 0

    def test_yaml_projection_exactly_one(self, repo_root):
        # YAML arm: exactly ONE value in config.example.yaml.
        text = (repo_root / "config.example.yaml").read_text()
        assert len(re.findall(r"projection_m_per_px_z0:\s*156543\.03", text)) == 1
        # POSITIVE CONTROL: a known key/value must match.
        assert "show_eudr_badge: false" in text
        # NEGATIVE CONTROL: a token that must never appear.
        assert "ZZZ_MUST_BE_ZERO" not in text

    def test_py_resolution_m_exactly_one(self, repo_root):
        # RESOLUTION_M is declared once (app/core/footprint.py); reads reference it.
        # The VALUE is fixed here on purpose: this census cannot self-correct the way the
        # TS parity test does (that one READS footprint.py), so a changed declaration MUST
        # come here too. That is the census doing its job, not an obstacle.
        assert self._py_decl_count(r"^RESOLUTION_M\s*=\s*11\.132", repo_root) == 1
        # The symbol's READS are anchored to the symbol: a bare 10 is never swept.
        assert self._py_decl_count(r"RESOLUTION_M", repo_root) >= 3

    def test_py_meters_per_degree_exactly_one(self, repo_root):
        # METERS_PER_DEGREE is declared once (app/core/footprint.py:21).
        assert self._py_decl_count(r"^METERS_PER_DEGREE\s*=\s*111_320\.0", repo_root) == 1

    def test_py_coarsen_step_exactly_one(self, repo_root):
        # COARSEN_STEP: the ONE declaration at app/tier_contract.py. The census
        # targets the literal assignment, so it stays exactly one.
        assert self._py_decl_count(r"^COARSEN_STEP\s*=\s*4\b", repo_root) == 1

    def test_py_supported_zoom_domain_exactly_one(self, repo_root):
        assert (
            self._py_decl_count(r"^SUPPORTED_ZOOM_DOMAIN\s*:\s*tuple\[int, int\]\s*=\s*\(0,\s*22\)", repo_root)
            == 1
        )

    def test_perturbation_control_proves_consumers_read(self):
        # Perturbing the single PY declaration must make the dependent
        # validator fixture red, proving the validator READS config, not a copy.
        # (The declaration lives in app/config.py; UiConfig reads it.)
        with pytest.raises(ValidationError, match=r"check 6"):
            UiConfig(render_bands=_shipped(), projection_m_per_px_z0=PROJECTION_M_PER_PX_Z0_DEFAULT + 50000.0)

    def test_band_table_appears_only_in_expected_places(self, repo_root):
        # The SEVEN-row table must appear in
        # config.example.yaml and the superseded FIVE-row power-of-step table must not.
        # Expressed as a ROW property (zoom_min/zoom_max/agg), never on bare agg values.
        yaml_text = (repo_root / "config.example.yaml").read_text()
        ui_block = yaml_text.split("render_bands:")[1].split("hysteresis_zoom:")[0]
        shipped_rows = [
            "zoom_min: 16, zoom_max: 22, agg: 1",
            "zoom_min: 13, zoom_max: 15, agg: 8",
            "zoom_min: 12, zoom_max: 12, agg: 16",
            "zoom_min:  9, zoom_max: 11, agg: 125",
            "zoom_min:  6, zoom_max:  8, agg: 960",
            "zoom_min:  3, zoom_max:  5, agg: 7500",
            "zoom_min:  0, zoom_max:  2, agg: 60000",
        ]
        for row in shipped_rows:
            assert row in ui_block
        # the superseded FIVE-row table (z17/z13/z9/z5/z0) must not appear in the shipped
        # ui.render_bands block — its ROWS, not its bare agg values (which the new table
        # also uses, e.g. agg 1 and agg 16).
        superseded_rows = [
            "zoom_min: 17, zoom_max: 22, agg: 1",
            "zoom_min: 13, zoom_max: 16, agg: 16",
            "zoom_min:  9, zoom_max: 12, agg: 256",
            "zoom_min:  5, zoom_max:  8, agg: 4096",
            "zoom_min:  0, zoom_max:  4, agg: 65536",
        ]
        for row in superseded_rows:
            assert row not in ui_block


# ─────────────────────────────────────────────────────────────────────────────────
# SERVER-SIDE ARM OF THE TWO-SIDED JOIN: Pydantic defaults == config.example.yaml
# ─────────────────────────────────────────────────────────────────────────────────
class TestServerParity:
    def test_pydantic_defaults_equal_config_example(self):
        data = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
        ui = UiConfig()  # the documented defaults (absent ui: block path)

        assert ui.hysteresis_zoom == data["ui"]["hysteresis_zoom"] == 0.5
        assert ui.projection_m_per_px_z0 == data["ui"]["projection_m_per_px_z0"] == 156543.03
        assert [(b.zoom_min, b.zoom_max, b.agg, b.cell_px) for b in ui.render_bands] == [
            (r["zoom_min"], r["zoom_max"], r["agg"], r["cell_px"]) for r in data["ui"]["render_bands"]
        ]

    def test_pydantic_defaults_validate(self):
        # The shipped defaults pass all six checks.
        UiConfig()


# ─────────────────────────────────────────────────────────────────────────────────
# /api/meta rides the chain (server layers): default + override pass-through
# ─────────────────────────────────────────────────────────────────────────────────
def test_api_meta_returns_render_bands_at_defaults(client):
    resp = client.get("/api/meta")
    assert resp.status_code == 200
    data = resp.json()
    assert data["hysteresis_zoom"] == 0.5
    assert data["projection_m_per_px_z0"] == 156543.03
    # The enabled set at defaults is [1,8,16,125], with
    # [960,7500,60000] opt-in only. /api/meta marks the non-enabled bands disabled via the
    # ONE reader (materialisation_factors), so each band dict carries the server-
    # derived `disabled` flag. Assert the flag EXPLICITLY per band.
    assert data["render_bands"] == [
        {"zoom_min": 16, "zoom_max": 22, "agg": 1, "cell_px": 4, "disabled": False},
        {"zoom_min": 13, "zoom_max": 15, "agg": 8, "cell_px": 4, "disabled": False},
        {"zoom_min": 12, "zoom_max": 12, "agg": 16, "cell_px": 4, "disabled": False},
        {"zoom_min": 9, "zoom_max": 11, "agg": 125, "cell_px": 4, "disabled": False},
        {"zoom_min": 6, "zoom_max": 8, "agg": 960, "cell_px": 4, "disabled": True},
        {"zoom_min": 3, "zoom_max": 5, "agg": 7500, "cell_px": 4, "disabled": True},
        {"zoom_min": 0, "zoom_max": 2, "agg": 60000, "cell_px": 4, "disabled": True},
    ]


def test_api_meta_returns_render_bands_at_overrides(client):
    from app.api.routers.lists import get_config
    from app.config import AppConfig, DatasetConfig

    client.app.dependency_overrides[get_config] = lambda: AppConfig(
        datasets=DatasetConfig(uris={}),
        ui=UiConfig(
            render_bands=[
                RenderBand(zoom_min=16, zoom_max=22, agg=1, cell_px=4),
                RenderBand(zoom_min=13, zoom_max=15, agg=8, cell_px=4),
                RenderBand(zoom_min=12, zoom_max=12, agg=16, cell_px=4),
                RenderBand(zoom_min=9, zoom_max=11, agg=125, cell_px=4),
                RenderBand(zoom_min=6, zoom_max=8, agg=960, cell_px=4),
                RenderBand(zoom_min=3, zoom_max=5, agg=7500, cell_px=4),
                RenderBand(zoom_min=0, zoom_max=2, agg=60000, cell_px=4),
            ],
            hysteresis_zoom=0.75,
            projection_m_per_px_z0=156543.03,
        ),
    )
    try:
        resp = client.get("/api/meta")
        assert resp.status_code == 200
        data = resp.json()
        assert data["hysteresis_zoom"] == 0.75
        assert data["projection_m_per_px_z0"] == 156543.03
    finally:
        client.app.dependency_overrides.clear()


def test_supported_zoom_domain_constant_value():
    assert SUPPORTED_ZOOM_DOMAIN == (0, 22)
