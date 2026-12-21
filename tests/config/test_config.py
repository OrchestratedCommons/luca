# SPDX-License-Identifier: Apache-2.0
import pathlib, pytest

def test_resolved_uri_from_root():
    from app.config import AppConfig, resolved_uri
    import yaml, pathlib
    base = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    base["datasets"]["root"] = "/srv/datasets"
    cfg = AppConfig(**base)
    assert resolved_uri(cfg.datasets, "pixel_area") == "/srv/datasets/v5/area_m_10m_f32.zarr"

def test_resolved_uri_cloud_root():
    from app.config import AppConfig, resolved_uri
    import yaml, pathlib
    base = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    base["datasets"]["root"] = "s3://my-bucket/prefix"
    cfg = AppConfig(**base)
    assert resolved_uri(cfg.datasets, "pixel_area") == "s3://my-bucket/prefix/v5/area_m_10m_f32.zarr"

def test_resolved_uri_absolute_override():
    from app.config import DatasetConfig, resolved_uri
    cfg = DatasetConfig(root="./data/current", uris={"x": "s3://abs/y.zarr"})
    assert resolved_uri(cfg, "x") == "s3://abs/y.zarr"

def test_storage_options_passthrough_no_credentials():
    from app.config import DatasetConfig, resolved_storage_options
    cfg = DatasetConfig(root="s3://b/p", uris={}, storage_options={"profile": "myorg"})
    opts = resolved_storage_options(cfg)
    assert opts == {"profile": "myorg"}          # pass-through, nothing injected/dropped
    for k in ("key", "secret", "token", "aws_access_key_id"):
        assert k not in opts
    assert resolved_storage_options(DatasetConfig(root="s3://b/p", uris={})) == {}


def test_dataset_source_projection_accepts_three_kinds():
    from app.config import DatasetConfig

    cfg = DatasetConfig(
        root="./data/current",
        uris={"x": "{root}/x.zarr"},
        sources={
            "local": {"source_kind": "local", "location": "./data/local.zarr"},
            "https": {"source_kind": "https", "location": "https://example.com/a.zarr"},
            "s3": {"source_kind": "s3", "location": "s3://bucket/a.zarr"},
        },
    )

    assert cfg.sources["local"].source_kind == "local"
    assert cfg.sources["https"].source_kind == "https"
    assert cfg.sources["s3"].source_kind == "s3"
    assert cfg.sources["s3"].requester_pays is False


@pytest.mark.parametrize(
    "source,match",
    [
        ({"source_kind": "local", "location": "s3://bucket/a.zarr"}, "local source.location"),
        ({"source_kind": "https", "location": "s3://bucket/a.zarr"}, "https source.location"),
        ({"source_kind": "s3", "location": "./data/local.zarr"}, "s3 source.location"),
        ({"source_kind": "ftp", "location": "ftp://example.com/a.zarr"}, "source_kind"),
    ],
)
def test_dataset_source_projection_rejects_inconsistent_locations(source, match):
    from app.config import DatasetConfig
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match=match):
        DatasetConfig(root="./data/current", uris={"x": "{root}/x.zarr"}, sources={"x": source})


@pytest.mark.parametrize(
    "source_kind,location",
    [
        ("local", "./data/local.zarr"),
        ("https", "https://example.com/a.zarr"),
    ],
)
def test_dataset_source_requester_pays_illegal_off_s3_projection(source_kind, location):
    from app.config import DatasetConfig
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="requester_pays"):
        DatasetConfig(
            root="./data/current",
            uris={"x": "{root}/x.zarr"},
            sources={
                "x": {
                    "source_kind": source_kind,
                    "location": location,
                    "requester_pays": True,
                }
            },
        )


def test_extra_ignored():
    from app.config import AppConfig
    import yaml
    base = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    # Add an extra field that should be ignored
    base["analysis"]["exclusions"] = True
    cfg = AppConfig(**base)
    # Should load successfully and the field should be absent
    assert not hasattr(cfg.analysis, "exclusions")


@pytest.mark.register
def test_example_config_loads_clean():
    """Positive control: the tracked example loads as a valid AppConfig, and the overlay path
    (load_config) still yields a valid config."""
    from app.config import AppConfig, load_config
    import yaml, pathlib
    data = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    cfg = AppConfig(**data)                        # must not raise
    assert cfg.datasets.root
    assert set(cfg.datasets.uris) >= {"pixel_area", "tcl_year"}
    merged = load_config("config.yaml")            # overlay: example base under the deployer's config.yaml
    assert merged.datasets.root                     # overlay still produces a valid config


# --- tripwire: no deployment-specific literals in the config example or the config defaults ---
# A guard for specific removed literals (an internal bucket prefix, an internal AWS profile, a machine's dataset
# folder), not a general bucket detector. The tokens are assembled here so this file does not contain them.
_TRIPWIRE_TARGETS = ["config.example.yaml", "app/config.py"]
_BANNED = "|".join(("s3://" + "gfw" + "pro", "town1" + "-ro", "/mnt/[a-z]/datasets/sourcefiles", "[A-Z]:/datasets/sourcefiles"))


@pytest.mark.register
def test_no_committed_env_specific_literals():
    """Tripwire: real bucket / profile / host-path literals must not appear in the tracked config
    example or the config model defaults."""
    import subprocess, pathlib
    root = pathlib.Path(__file__).parent.parent.parent
    r = subprocess.run(["grep", "-rInE", _BANNED, *_TRIPWIRE_TARGETS],
                       cwd=root, capture_output=True, text=True)
    assert r.returncode == 1, f"Committed env-specific literal found:\n{r.stdout}"


@pytest.mark.register
def test_no_committed_env_specific_literals_negative_control():
    """Negative control: prove the tripwire grep actually fires on a seeded violation."""
    import subprocess, tempfile, pathlib
    with tempfile.TemporaryDirectory() as d:
        (pathlib.Path(d) / "config.example.yaml").write_text('s3_bucket: "s3://' + 'gfw' + 'pro-seeded-violation/x"\n')
        r = subprocess.run(["grep", "-rInE", _BANNED, "config.example.yaml"],
                           cwd=d, capture_output=True, text=True)
        assert r.returncode == 0 and "seeded-violation" in r.stdout


@pytest.mark.register
def test_no_dead_analysis_fields():
    """Dead fields removed from the model (regression guard against re-introduction)."""
    from app.config import AnalysisConfig
    a = AnalysisConfig()
    assert not hasattr(a, "baselines")
    assert not hasattr(a, "drivers_count")
    assert not hasattr(a, "alerts_stamp_date")


@pytest.mark.register
def test_a_legacy_alerts_stamp_date_key_still_loads_and_is_ignored():
    """An existing deployment config may still carry the removed key: it loads and is not consulted."""
    from app.config import AnalysisConfig, resolve_alerts_window
    cfg = AnalysisConfig(alerts_stamp_date="2026-06-30")
    assert not hasattr(cfg, "alerts_stamp_date")
    assert resolve_alerts_window(cfg, today="2026-12-07")["end_date"] == "2026-12-07"


@pytest.mark.register
def test_wsl_path_removed():
    """_wsl_path baking is gone (no env-specific path translation in code)."""
    import app.config as c
    assert not hasattr(c, "_wsl_path")


def test_resolve_alerts_window_defaults():
    from app.config import AnalysisConfig, resolve_alerts_window
    cfg = AnalysisConfig()
    w = resolve_alerts_window(cfg, today="2026-12-07")
    assert w["start_date"] == "2026-01-01"
    assert w["start_mode"] == "auto"
    assert w["end_date"] == "2026-12-07"          # no coverage chain: the run date
    assert w["end_mode"] == "open_run_date"
    assert w["confidence_min"] == 3


def test_resolve_window_custom():
    from app.config import AnalysisConfig, resolve_alerts_window
    cfg = AnalysisConfig(alerts_start_date="2026-02-15", alerts_end_date="2026-05-20")
    w = resolve_alerts_window(cfg)
    assert w["start_date"] == "2026-02-15"
    assert w["start_mode"] == "custom"
    assert w["end_date"] == "2026-05-20"
    assert w["end_mode"] == "custom"


def test_resolve_window_rejects_out_of_bounds():
    from app.config import AnalysisConfig, resolve_alerts_window
    # start < floor
    cfg = AnalysisConfig(alerts_start_date="2025-12-31")
    with pytest.raises(ValueError):
        resolve_alerts_window(cfg)

    # end > stamp
    cfg = AnalysisConfig(alerts_end_date="2026-07-01")
    with pytest.raises(ValueError):
        resolve_alerts_window(cfg, today="2026-06-30")

    # start > end
    cfg = AnalysisConfig(alerts_start_date="2026-04-01", alerts_end_date="2026-03-01")
    with pytest.raises(ValueError):
        resolve_alerts_window(cfg)


def test_analysis_config_threshold_defaults():
    """Verify AnalysisConfig defaults none_floor_ha/mixed_threshold and config.example.yaml loads both."""
    from app.config import AnalysisConfig, AppConfig
    import yaml
    
    cfg = AnalysisConfig()
    assert cfg.none_floor_ha == 0.01
    assert cfg.mixed_threshold == 0.5

    data = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    app_cfg = AppConfig(**data)
    assert app_cfg.analysis.none_floor_ha == 0.01
    assert app_cfg.analysis.mixed_threshold == 0.5


@pytest.mark.register
def test_analysis_config_rejects_invalid_mixed_threshold():
    from app.config import AnalysisConfig
    with pytest.raises(ValueError, match="mixed_threshold"):
        AnalysisConfig(mixed_threshold=-0.1)
    with pytest.raises(ValueError, match="mixed_threshold"):
        AnalysisConfig(mixed_threshold=1.1)


@pytest.mark.register
def test_analysis_config_rejects_negative_none_floor_ha():
    from app.config import AnalysisConfig
    with pytest.raises(ValueError, match="none_floor_ha"):
        AnalysisConfig(none_floor_ha=-0.01)


@pytest.mark.register
def test_analysis_config_accepts_threshold_bounds_inclusive():
    """Positive control: the [0,1] / >=0 boundaries are inclusive (no false rejects)."""
    from app.config import AnalysisConfig
    AnalysisConfig(mixed_threshold=0.0)
    AnalysisConfig(mixed_threshold=1.0)
    AnalysisConfig(none_floor_ha=0.0)


@pytest.mark.register
def test_ui_config_defaults_and_overrides():
    from app.config import AppConfig
    from pydantic import ValidationError
    import yaml

    # 1. Default from example
    data = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    cfg = AppConfig(**data)
    assert cfg.ui.show_eudr_badge is False

    # 2. Override to True
    base = dict(data)
    base["ui"] = {"show_eudr_badge": True}
    cfg_override = AppConfig(**base)
    assert cfg_override.ui.show_eudr_badge is True

    # 3. Backward-compat (pure default path)
    base_no_ui = dict(data)
    if "ui" in base_no_ui:
        del base_no_ui["ui"]
    cfg_no_ui = AppConfig(**base_no_ui)
    assert cfg_no_ui.ui.show_eudr_badge is False

    # 4. extra="ignore"
    base_extra = dict(data)
    base_extra["ui"] = {"show_eudr_badge": True, "unknown_field": "hello"}
    cfg_extra = AppConfig(**base_extra)
    assert cfg_extra.ui.show_eudr_badge is True
    assert not hasattr(cfg_extra.ui, "unknown_field")

    # 5. ValidationError on malformed value
    base_invalid = dict(data)
    base_invalid["ui"] = {"show_eudr_badge": "maybe"}
    with pytest.raises(ValidationError):
        AppConfig(**base_invalid)


@pytest.mark.register
def test_lattice_loads_at_config_time_and_non_integers_are_refused():
    """The lattice of tier factors LOADS at config time, and non-integer / non-positive factors are
    REFUSED. The power-of-step predicate is retired, so [1, 2, 4, 8] is a lawful ladder too.
    """
    from app.config import AppConfig
    from pydantic import ValidationError
    import yaml

    data = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    data["analysis"]["tier_factor_ladder"] = [1, 8, 16, 125, 960, 7500, 60000]
    cfg = AppConfig(**data)
    assert cfg.analysis.tier_factor_ladder == [1, 8, 16, 125, 960, 7500, 60000]

    # non-integers and non-positive factors are REFUSED at config load.
    for bad in ([0], [-1], [3.5]):
        data2 = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
        data2["analysis"]["tier_factor_ladder"] = bad
        with pytest.raises(ValidationError):
            AppConfig(**data2)


@pytest.mark.register
def test_tier_factor_ladder_valid_power_ladder_loads():
    """The tier-factor lattice (not a power-of-4 ladder) loads."""
    from app.config import AppConfig
    import yaml

    data = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    data["analysis"]["tier_factor_ladder"] = [1, 8, 16, 125, 960, 7500, 60000]

    cfg = AppConfig(**data)
    assert cfg.analysis.tier_factor_ladder == [1, 8, 16, 125, 960, 7500, 60000]


def test_analysis_budget_defaults_and_override():
    from app.config import AnalysisConfig, AppConfig
    import yaml

    cfg = AnalysisConfig()
    assert cfg.memory_budget_gb == 2.0
    assert cfg.budget_near_fraction == 0.8

    data = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    data["analysis"]["memory_budget_gb"] = 2.0
    data["analysis"]["budget_near_fraction"] = 0.9
    app_cfg = AppConfig(**data)
    assert app_cfg.analysis.memory_budget_gb == 2.0
    assert app_cfg.analysis.budget_near_fraction == 0.9


def test_memory_default_matches_example_and_min():
    """The example file, the code default and the recommended minimum agree."""
    from app.config import AnalysisConfig
    from app.runtime_settings import APP_MIN_GB_DEFAULT
    import yaml

    example_gb = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())["analysis"]["memory_budget_gb"]
    default_gb = AnalysisConfig().memory_budget_gb
    assert example_gb == default_gb == 2.0
    assert example_gb >= APP_MIN_GB_DEFAULT


def test_fresh_config_not_below_recommended(tmp_path, monkeypatch):
    """A fresh install (the example with no config.yaml) is not below the recommended minimum."""
    from app.config import load_config
    from app.runtime_settings import APP_MIN_GB_DEFAULT
    import shutil

    monkeypatch.chdir(tmp_path)
    shutil.copyfile(pathlib.Path(__file__).resolve().parents[2] / "config.example.yaml", tmp_path / "config.example.yaml")
    cfg = load_config("config.yaml")
    assert cfg.analysis.memory_budget_gb >= APP_MIN_GB_DEFAULT


def test_saved_budget_kept(tmp_path, monkeypatch):
    """An existing config.yaml value still wins over the example default."""
    from app.config import load_config
    import shutil

    monkeypatch.chdir(tmp_path)
    shutil.copyfile(pathlib.Path(__file__).resolve().parents[2] / "config.example.yaml", tmp_path / "config.example.yaml")
    (tmp_path / "config.yaml").write_text("analysis:\n  memory_budget_gb: 1.5\n")
    cfg = load_config("config.yaml")
    assert cfg.analysis.memory_budget_gb == 1.5


@pytest.mark.register
def test_analysis_budget_rejects_invalid_values():
    from app.config import AnalysisConfig

    with pytest.raises(ValueError, match="memory_budget_gb"):
        AnalysisConfig(memory_budget_gb=0)
    with pytest.raises(ValueError, match="memory_budget_gb"):
        AnalysisConfig(memory_budget_gb=-1)
    with pytest.raises(ValueError, match="budget_near_fraction"):
        AnalysisConfig(budget_near_fraction=0)
    with pytest.raises(ValueError, match="budget_near_fraction"):
        AnalysisConfig(budget_near_fraction=1.1)


def test_security_config_credmanager_fields_parse_and_validate():
    from app.config import SecurityConfig

    cfg = SecurityConfig(
        credential_manager_names={"google": ["GOOGLE_MAPS_TILE_API_KEY"]},
        powershell_path="/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
        cred_resolver_timeout_s=4.0,
    )
    assert cfg.credential_manager_names["google"] == ["GOOGLE_MAPS_TILE_API_KEY"]
    assert cfg.powershell_path
    assert cfg.cred_resolver_timeout_s == 4.0

    with pytest.raises(ValueError, match="cred_resolver_timeout_s"):
        SecurityConfig(cred_resolver_timeout_s=0)


def test_config_example_api_keys_are_placeholders_only():
    import yaml

    data = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    maps = data.get("maps", {})
    for key, value in maps.items():
        if key.endswith("_api_key"):
            assert value is None


def test_maps_config_per_provider_zoom_defaults():
    from app.config import MapsConfig

    cfg = MapsConfig()
    assert cfg.basemap_provider_max_zoom["google"] == 22   # verified Google Map Tiles API ceiling
    assert cfg.basemap_provider_max_zoom["planet"] == 18
    assert cfg.basemap_provider_max_zoom["osm"] == 19
    assert cfg.basemap_max_zoom == 15   # global unknown-provider fallback


def test_maps_config_per_provider_zoom_override_replaces():
    from app.config import MapsConfig

    cfg = MapsConfig(basemap_provider_max_zoom={"google": 21})   # distinct from default 22
    assert cfg.basemap_provider_max_zoom["google"] == 21
    assert "planet" not in cfg.basemap_provider_max_zoom   # dict REPLACES, no deep-merge


def test_disjoint_tree_negative_control():
    from pydantic import ValidationError
    from app.config import DatasetConfig

    with pytest.raises(ValidationError, match="disjoint"):
        DatasetConfig(root="./data/shared", cache_dir="./data/shared/cache", uris={})


def test_disjoint_tree_remote_skips():
    from app.config import DatasetConfig

    DatasetConfig(root="s3://bucket/prefix", cache_dir="./data/cache", uris={})


def test_distribution_config_hardening_defaults_and_example_load():
    from app.config import AppConfig, DistributionConfig
    import yaml

    d = DistributionConfig()
    assert d.manifest_max_datasets == 32
    assert d.manifest_max_subset_entries == 32
    assert d.max_url_length == 4096
    assert d.max_target_subpath_length == 1024
    assert d.artifact_max_bytes == 8 * 1024 * 1024 * 1024
    assert d.extracted_max_bytes == 32 * 1024 * 1024 * 1024
    assert d.extracted_size_tolerance_bytes == 64 * 1024
    assert d.archive_member_max_count == 200000
    assert d.archive_member_max_bytes == 4 * 1024 * 1024 * 1024
    assert d.max_compression_ratio == 512.0

    data = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    cfg = AppConfig(**data)
    assert cfg.datasets.distribution.artifact_max_bytes == 8 * 1024 * 1024 * 1024


@pytest.mark.register
@pytest.mark.parametrize(
    "field,value,match",
    [
        ("manifest_max_datasets", 0, "manifest_max_datasets"),
        ("manifest_max_subset_entries", 0, "manifest_max_subset_entries"),
        ("max_url_length", 0, "max_url_length"),
        ("max_target_subpath_length", 0, "max_target_subpath_length"),
        ("artifact_max_bytes", 0, "artifact_max_bytes"),
        ("extracted_max_bytes", 0, "extracted_max_bytes"),
        ("archive_member_max_count", 0, "archive_member_max_count"),
        ("extracted_size_tolerance_bytes", -1, "extracted_size_tolerance_bytes"),
        ("archive_member_max_bytes", 0, "archive_member_max_bytes"),
        ("max_compression_ratio", 1.0, "max_compression_ratio"),
    ],
)
def test_distribution_config_hardening_rejects_non_positive(field, value, match):
    from app.config import DistributionConfig

    kwargs = {field: value}
    with pytest.raises(ValueError, match=match):
        DistributionConfig(**kwargs)


def test_distribution_config_subset_cap_cannot_exceed_dataset_cap():
    from app.config import DistributionConfig

    with pytest.raises(ValueError, match="manifest_max_subset_entries"):
        DistributionConfig(manifest_max_datasets=4, manifest_max_subset_entries=5)


@pytest.mark.register
def test_viz_worker_config_rejects_negative_poll_interval():
    from pydantic import ValidationError
    from app.config import VizWorkerConfig

    with pytest.raises(ValidationError, match="viz_worker.poll_interval_s"):
        VizWorkerConfig(poll_interval_s=-1)


@pytest.mark.register
def test_viz_worker_config_rejects_zero_batch_limit():
    from pydantic import ValidationError
    from app.config import VizWorkerConfig

    with pytest.raises(ValidationError, match="viz_worker.batch_limit"):
        VizWorkerConfig(batch_limit=0)


@pytest.mark.register
def test_viz_worker_config_rejects_negative_timeouts():
    from pydantic import ValidationError
    from app.config import VizWorkerConfig

    with pytest.raises(ValidationError, match="viz_worker.stale_processing_timeout_s"):
        VizWorkerConfig(stale_processing_timeout_s=-1)
    with pytest.raises(ValidationError, match="viz_worker.per_location_timeout_s"):
        VizWorkerConfig(per_location_timeout_s=-1)


@pytest.mark.register
def test_viz_worker_config_rejects_parallel_drain():
    from pydantic import ValidationError
    from app.config import VizWorkerConfig

    with pytest.raises(ValidationError, match="max_concurrent_locations"):
        VizWorkerConfig(max_concurrent_locations=2)


@pytest.mark.register
def test_app_config_defaults_viz_worker():
    from app.config import AppConfig, DatasetConfig

    cfg = AppConfig(datasets=DatasetConfig(root="./data/current", uris={}))
    # The shipped default must schedule the drain loop; see test_shipped_default_schedules_the_drain_loop.
    assert cfg.viz_worker.poll_interval_s == 30


@pytest.mark.register
def test_shipped_default_schedules_the_drain_loop():
    """The SHIPPED default must actually schedule the worker.

    app.api.main starts the drain loop only when `poll_interval_s > 0`. A default of 0 would leave
    the worker enabled but dark: every other check could pass while a tagged AOI sat at Requested
    forever. This asserts the exact predicate main.py gates on. It FAILS if poll_interval_s ever
    defaults back to 0.
    """
    from app.config import AppConfig, DatasetConfig

    cfg = AppConfig(datasets=DatasetConfig(root="./data/current", uris={}))

    assert cfg.viz_worker.enabled is True
    # the literal predicate in app/api/main.py that schedules the loop
    assert cfg.viz_worker.poll_interval_s > 0, (
        "shipped default would leave the drain loop UNSCHEDULED — the worker would be "
        "enabled but never run"
    )


@pytest.mark.register
def test_viz_worker_rejects_enabled_with_zero_interval():
    """The enabled-but-dark combination must fail loud, not silently mean 'off'."""
    from pydantic import ValidationError

    from app.config import VizWorkerConfig

    with pytest.raises(ValidationError, match="enabled-but-dark"):
        VizWorkerConfig(enabled=True, poll_interval_s=0)

    # and the explicit, honest way to turn it off still works
    off = VizWorkerConfig(enabled=False, poll_interval_s=0)
    assert off.enabled is False
