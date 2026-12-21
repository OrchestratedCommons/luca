# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import json
from pathlib import Path

import pytest
import s3fs

from app.config import AppConfig, DatasetConfig, SecurityConfig
from app.core import sourceconfig
from app.core.datasets import _DATASET_KEYS, dataset_versions
from app.core import secretstore

pytestmark = pytest.mark.register


def _cfg(
    tmp_path: Path,
    *,
    root: str = "s3://bucket/prefix",
    storage_options: dict | None = None,
    sources: dict | None = None,
) -> AppConfig:
    ds = DatasetConfig(
        root=root,
        uris={k: "{root}/test.zarr" for k in _DATASET_KEYS},
        storage_options=storage_options or {},
        sources=sources or {},
        source_store_path=str(tmp_path / "source_config.json"),
    )
    return AppConfig(
        datasets=ds,
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )


def test_effective_storage_options_stored_credential_wins_without_a_higher_tier(tmp_path, monkeypatch):
    # the store is the chain's LAST tier (env / Docker secret / credential manager beat it; see
    # tests/core/test_credential_chain.py); with none of them set it beats the config pair and the ambient profile.
    cfg = _cfg(tmp_path, storage_options={"profile": "myorg"})

    secretstore.store_credential("dataset_source_s3", "STORED-SECRET", "STORED-KEY", cfg)

    options, origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert options["key"] == "STORED-KEY"
    assert options["secret"] == "STORED-SECRET"
    assert "profile" not in options
    assert origin == "stored"


def test_effective_storage_options_falls_back_to_ambient_without_stored(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path, storage_options={"profile": "myorg"})
    monkeypatch.delenv("LUC_ANALYTICS_SOURCE_S3_KEY", raising=False)

    options, origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    # the source's region rides the options (config, default us-east-1)
    assert options == {"profile": "myorg", "client_kwargs": {"region_name": "us-east-1"}}
    assert "key" not in options
    assert "secret" not in options
    assert origin == "ambient"


def test_effective_storage_options_config_env_wins_over_profile_and_strips_loser(tmp_path, monkeypatch):
    cfg = _cfg(
        tmp_path,
        storage_options={"profile": "myorg", "anon": True, "token": "STALE-TOKEN"},
    )
    monkeypatch.setenv("LUC_ANALYTICS_SOURCE_S3_KEY", "ENV-KEY:ENV-SECRET")

    options, origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert options["key"] == "ENV-KEY"
    assert options["secret"] == "ENV-SECRET"
    assert "profile" not in options
    assert "anon" not in options
    assert "token" not in options
    assert origin == "env"  # the env tier is named by its own origin (not folded into "config")


def test_effective_storage_options_config_pair_wins_and_reports_config_origin(tmp_path, monkeypatch):
    cfg = _cfg(
        tmp_path,
        storage_options={
            "aws_access_key_id": "CFG-KEY",
            "aws_secret_access_key": "CFG-SECRET",
            "aws_session_token": "CFG-SESSION-TOKEN",
            "profile": "myorg",
        },
    )
    monkeypatch.delenv("LUC_ANALYTICS_SOURCE_S3_KEY", raising=False)

    options, origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert options["key"] == "CFG-KEY"
    assert options["secret"] == "CFG-SECRET"
    assert options["aws_session_token"] == "CFG-SESSION-TOKEN"
    assert "aws_access_key_id" not in options
    assert "aws_secret_access_key" not in options
    assert "profile" not in options
    assert origin == "config"


def test_effective_storage_options_stored_s3_credential_strips_config_token_family(tmp_path, monkeypatch):
    cfg = _cfg(
        tmp_path,
        storage_options={
            "aws_access_key_id": "CFG-KEY",
            "aws_secret_access_key": "CFG-SECRET",
            "aws_session_token": "CFG-SESSION-TOKEN",
            "token": "CFG-TOKEN",
            "profile": "myorg",
        },
    )
    secretstore.store_credential("dataset_source_s3", "STORED-SECRET", "STORED-KEY", cfg)

    options, origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert options["key"] == "STORED-KEY"
    assert options["secret"] == "STORED-SECRET"
    assert "aws_session_token" not in options
    assert "token" not in options
    assert "profile" not in options
    assert origin == "stored"


@pytest.mark.parametrize(
    "storage_options,stored_credential,env_auth",
    [
        ({"token": "ALT-TOKEN", "auth": "legacy:pair"}, ("stored-user", "STORED-PASS"), None),
        ({"token": "ALT-TOKEN", "auth": "legacy:pair"}, None, "env-user:env-pass"),
        (
            {
                "username": "cfg-user",
                "password": "cfg-pass",
                "token": "ALT-TOKEN",
                "auth": "legacy:pair",
            },
            None,
            None,
        ),
        ({"token": "ALT-TOKEN"}, None, None),
    ],
)
def test_https_source_is_refused_with_clear_message(
    tmp_path,
    monkeypatch,
    storage_options,
    stored_credential,
    env_auth,
):
    cfg = _cfg(
        tmp_path,
        root="./data/current",
        storage_options=storage_options,
        sources={
            "pixel_area": {
                "source_kind": "https",
                "location": "https://example.com/pixel_area.zarr",
            }
        },
    )

    if env_auth is None:
        monkeypatch.delenv("LUC_ANALYTICS_SOURCE_HTTPS_AUTH", raising=False)
    else:
        monkeypatch.setenv("LUC_ANALYTICS_SOURCE_HTTPS_AUTH", env_auth)

    if stored_credential is not None:
        username, password = stored_credential
        secretstore.store_credential("dataset_source_https", password, username, cfg)

    with pytest.raises(RuntimeError) as excinfo:
        sourceconfig.effective_storage_options(cfg, "pixel_area")

    msg = str(excinfo.value)
    assert "HTTPS dataset sources are not supported yet" in msg
    assert "the HTTP authentication path is untested" in msg
    assert "inert username/password storage_options" in msg
    assert "pixel_area" in msg
    assert "https://example.com/pixel_area.zarr" in msg

    with pytest.raises(RuntimeError, match="HTTPS dataset sources are not supported yet"):
        sourceconfig.open_zarr_call_args(cfg, "pixel_area")


def test_effective_storage_options_local_source_returns_none_and_omits_kwarg(tmp_path):
    cfg = _cfg(
        tmp_path,
        root="./data/current",
        storage_options={"profile": "myorg"},
        sources={"pixel_area": {"source_kind": "local", "location": "./data/local/pixel_area.zarr"}},
    )

    options, origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert options == {}
    assert origin == "none"

    uri, kwargs, credential_origin, _source = sourceconfig.open_zarr_call_args(cfg, "pixel_area")
    assert uri == "./data/local/pixel_area.zarr"
    assert credential_origin == "none"
    assert "storage_options" not in kwargs


def test_requester_pays_guard_off_never_sets_request_payer(tmp_path):
    cfg = _cfg(
        tmp_path,
        sources={"pixel_area": {"source_kind": "s3", "location": "s3://bucket/pixel_area.zarr"}},
    )

    options, _origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert "requester_pays" not in options

    fs = s3fs.S3FileSystem(anon=True, **options)
    assert fs.req_kw == {}


def test_requester_pays_opt_in_sets_request_payer(tmp_path):
    cfg = _cfg(
        tmp_path,
        sources={
            "pixel_area": {
                "source_kind": "s3",
                "location": "s3://bucket/pixel_area.zarr",
                "requester_pays": True,
            }
        },
    )

    options, _origin = sourceconfig.effective_storage_options(cfg, "pixel_area")
    assert options["requester_pays"] is True

    fs = s3fs.S3FileSystem(anon=True, **options)
    assert fs.req_kw == {"RequestPayer": "requester"}


def test_dataset_versions_reports_effective_source_provenance(tmp_path, monkeypatch):
    cfg = _cfg(
        tmp_path,
        root="./data/current",
        sources={
            "pixel_area": {
                "source_kind": "s3",
                "location": "s3://bucket/pixel_area.zarr",
                "requester_pays": True,
            }
        },
    )
    monkeypatch.setenv("LUC_ANALYTICS_SOURCE_S3_KEY", "ENV-KEY:ENV-SECRET")

    versions = dataset_versions(cfg)
    pixel_area = versions["pixel_area"]
    assert pixel_area["uri"] == "s3://bucket/pixel_area.zarr"
    assert pixel_area["source_kind"] == "s3"
    assert pixel_area["location_origin"] == "config"
    assert pixel_area["requester_pays"] is True
    assert pixel_area["credential_origin"] == "env"  # the env tier names itself

    # local fallback should not expose requester_pays in provenance
    assert versions["sbtn_area"]["source_kind"] == "local"
    assert "requester_pays" not in versions["sbtn_area"]


def test_dataset_versions_reports_config_pair_tier_as_config_origin(tmp_path, monkeypatch):
    cfg = _cfg(
        tmp_path,
        root="./data/current",
        storage_options={
            "aws_access_key_id": "CFG-KEY",
            "aws_secret_access_key": "CFG-SECRET",
        },
        sources={
            "pixel_area": {
                "source_kind": "s3",
                "location": "s3://bucket/pixel_area.zarr",
                "requester_pays": False,
            }
        },
    )
    monkeypatch.delenv("LUC_ANALYTICS_SOURCE_S3_KEY", raising=False)

    versions = dataset_versions(cfg)
    assert versions["pixel_area"]["credential_origin"] == "config"


def test_chokepoint_census_storage_options_assignment_is_sourceconfig_only():
    sourceconfig_src = Path("app/core/sourceconfig.py").read_text(encoding="utf-8")
    datasets_src = Path("app/core/datasets.py").read_text(encoding="utf-8")
    hydrate_src = Path("app/core/hydrate.py").read_text(encoding="utf-8")
    cli_src = Path("app/cli.py").read_text(encoding="utf-8")

    assert 'kwargs["storage_options"]' in sourceconfig_src
    assert 'kwargs["storage_options"]' not in datasets_src
    assert 'kwargs["storage_options"]' not in hydrate_src
    assert 'kwargs["storage_options"]' not in cli_src


def test_requester_pays_true_assignment_exists_in_single_app_location():
    hits: list[str] = []
    for path in Path("app").rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        if '["requester_pays"] = True' in text:
            hits.append(path.as_posix())

    assert hits == ["app/core/sourceconfig.py"]


def _s3_source(*, requester_pays: bool) -> sourceconfig.EffectiveSource:
    return sourceconfig.EffectiveSource(
        cfg_key="pixel_area",
        source_kind="s3",
        location="s3://bucket/pixel_area.zarr",
        location_origin="config",
        requester_pays=requester_pays,
    )


_ACCESS_DENIED_EXC = RuntimeError("AccessDenied: Request has failed with status code 403")


def test_classify_access_denied_without_opt_in_is_gate2():
    outcome = sourceconfig.classify_probe_outcome(
        _ACCESS_DENIED_EXC, _s3_source(requester_pays=False), credential_origin="stored"
    )
    assert outcome == "gate2_requester_pays_disabled"
    assert sourceconfig.probe_gate_for_outcome(outcome) == "2"


def test_classify_access_denied_with_opt_in_is_gate1():
    outcome = sourceconfig.classify_probe_outcome(
        _ACCESS_DENIED_EXC, _s3_source(requester_pays=True), credential_origin="stored"
    )
    assert outcome == "gate1_unauthorized"
    assert sourceconfig.probe_gate_for_outcome(outcome) == "1"


def test_classify_two_gates_never_collapse_and_no_generic_error():
    # The SAME exception on the SAME source with ONLY the flag changed must name two
    # DIFFERENT gates, and neither may collapse into a shared/generic `unauthorized` value.
    off = sourceconfig.classify_probe_outcome(
        _ACCESS_DENIED_EXC, _s3_source(requester_pays=False), credential_origin="stored"
    )
    on = sourceconfig.classify_probe_outcome(
        _ACCESS_DENIED_EXC, _s3_source(requester_pays=True), credential_origin="stored"
    )
    assert off == "gate2_requester_pays_disabled"
    assert on == "gate1_unauthorized"
    assert off != on
    assert "unauthorized_" not in off and not off.startswith("gate1")
    assert on.startswith("gate1")


def test_classify_network_outage_is_unreachable_not_gate1_no_credential():
    # A plain network outage on an s3 source whose credential_origin is 'ambient'
    # (working IAM / default chain in play) must NEVER be named a credential problem. It is
    # neither gate — sending the user to "add an access key ID and secret" for a
    # connectivity fault names the WRONG gate.
    outcome = sourceconfig.classify_probe_outcome(
        OSError("connection refused"), _s3_source(requester_pays=False), credential_origin="ambient"
    )
    assert outcome == "unreachable"
    assert sourceconfig.probe_gate_for_outcome(outcome) == "none"

    outcome = sourceconfig.classify_probe_outcome(
        ConnectionError("name resolution failed"), _s3_source(requester_pays=True), credential_origin="ambient"
    )
    assert outcome == "unreachable"
    assert sourceconfig.probe_gate_for_outcome(outcome) == "none"


def test_classify_unclassifiable_failure_says_so_not_guesses_gate():
    # A failure that is neither auth-shaped nor network-shaped must be reported explicitly
    # (unreachable), NOT guessed as gate1_no_credential just because origin is ambient.
    outcome = sourceconfig.classify_probe_outcome(
        RuntimeError("weird opaque driver error"), _s3_source(requester_pays=True), credential_origin="ambient"
    )
    assert outcome == "unreachable"
    assert sourceconfig.probe_gate_for_outcome(outcome) == "none"


def test_classify_gate1_no_credential_only_when_genuinely_no_credential_and_auth_shaped():
    # origin == "none" means no credential resolves at ANY tier; an auth-shaped refusal
    # there is the true "no credential" meaning, not a guessed gate on a network fault.
    outcome = sourceconfig.classify_probe_outcome(
        RuntimeError("Unauthorized: invalid credentials"),
        _s3_source(requester_pays=True),
        credential_origin="none",
    )
    assert outcome == "gate1_no_credential"
    assert sourceconfig.probe_gate_for_outcome(outcome) == "1"


def test_classify_non_access_denied_auth_refusal_names_a_gate():
    # 401/Unauthorized is an AUTH refusal (not AccessDenied-shaped): it must still name a
    # gate, not collapse into network/absent-store.
    off = sourceconfig.classify_probe_outcome(
        RuntimeError("Unauthorized: invalid credentials"), _s3_source(requester_pays=False), credential_origin="stored"
    )
    assert off == "gate2_requester_pays_disabled"
    on = sourceconfig.classify_probe_outcome(
        RuntimeError("Unauthorized: invalid credentials"), _s3_source(requester_pays=True), credential_origin="stored"
    )
    assert on == "gate1_unauthorized"


def test_classify_assertion_auth_refusal_names_gate_not_bad_store():
    # A lazy-open AccessDenied surfaces at the nonempty assertion. It must name the
    # gate, never collapse into a generic "bad store".
    src = _s3_source(requester_pays=True)
    outcome = sourceconfig.classify_assertion_probe_outcome(
        RuntimeError("AccessDenied: Request has failed with status code 403"),
        src,
        credential_origin="stored",
    )
    assert outcome == "gate1_unauthorized"


def test_classify_assertion_network_outage_is_unreachable_not_bad_store():
    src = _s3_source(requester_pays=True)
    outcome = sourceconfig.classify_assertion_probe_outcome(
        ConnectionError("connection reset"), src, credential_origin="stored"
    )
    assert outcome == "unreachable"


def test_classify_assertion_genuine_empty_store_is_not_a_zarr_store():
    src = _s3_source(requester_pays=True)
    # A genuine empty/malformed store raises the assertion's own "no data" RuntimeError —
    # neither auth nor network: that is the true absent-store answer.
    outcome = sourceconfig.classify_assertion_probe_outcome(
        RuntimeError("zarr-v3 source read returned no data for ds_key='pixel_area_zarr'"),
        src,
        credential_origin="stored",
    )
    assert outcome == "not_a_zarr_store"


def test_classify_gate1_decrypt_failed_when_store_unreadable():
    outcome = sourceconfig.classify_probe_outcome(
        secretstore.SecretStoreDecryptError("stored credential is unreadable"),
        _s3_source(requester_pays=True),
        credential_origin="stored",
    )
    assert outcome == "gate1_decrypt_failed"
    assert sourceconfig.probe_gate_for_outcome(outcome) == "1"


def test_classify_unreachable_for_non_access_denied_with_stored_credential():
    outcome = sourceconfig.classify_probe_outcome(
        OSError("temporary network issue"), _s3_source(requester_pays=True), credential_origin="stored"
    )
    assert outcome == "unreachable"
    assert sourceconfig.probe_gate_for_outcome(outcome) == "none"


def test_probe_gate_maps_success_and_not_a_zarr_store_to_none():
    assert sourceconfig.probe_gate_for_outcome("ok") == "none"
    assert sourceconfig.probe_gate_for_outcome("not_a_zarr_store") == "none"
    assert sourceconfig.probe_gate_for_outcome("unreachable") == "none"
    assert sourceconfig.probe_gate_for_outcome("timed_out") == "none"


def test_run_probe_leg_returns_within_bound():
    assert sourceconfig.run_probe_leg(lambda: 42, timeout_s=1.0) == 42


def test_run_probe_leg_times_out_within_bound():
    # A hang must be a classified failure (ProbeTimedOut) WITHIN the bound, never an
    # unbounded wait: the daemon worker is abandoned, not joined.
    import time

    start = time.monotonic()
    with pytest.raises(sourceconfig.ProbeTimedOut):
        sourceconfig.run_probe_leg(lambda: time.sleep(5), timeout_s=0.2)
    assert time.monotonic() - start < 2.0


def test_revoked_credential_fails_loud_in_analysis_path(tmp_path, monkeypatch):
    # A stored credential that AWS REJECTS must make the analysis path
    # RAISE — never return empty/partial results, never fall through to anonymous/ambient.
    import xarray as xr

    from app.core import datasets as datasets_mod

    cfg = _cfg(
        tmp_path,
        root="./data/current",
        sources={
            "pixel_area": {
                "source_kind": "s3",
                "location": "s3://rejected-bucket/pixel_area.zarr",
                "requester_pays": True,
            }
        },
    )
    # Persist the credential that AWS rejects (revoked / no permission).
    secretstore.store_credential("dataset_source_s3", "REVOKED-SECRET", "REVOKED-KEY", cfg)

    nonempty_calls = {"n": 0}

    def _denied(*_args, **_kwargs):
        raise RuntimeError("AccessDenied: Request has failed with status code 403")

    def _spy_nonempty(*_args, **_kwargs):
        nonempty_calls["n"] += 1

    monkeypatch.setattr(xr, "open_zarr", _denied)
    monkeypatch.setattr(datasets_mod, "_assert_nonempty_source", _spy_nonempty)

    # The analysis path must RAISE after maybe_raise_requester_pays_refusal: with
    # requester-pays ON the refusal guard stays silent and the original AccessDenied is
    # re-raised by the bare raise — it must NOT degrade into an empty/partial result dict.
    with pytest.raises(RuntimeError):
        datasets_mod.open_datasets(cfg)

    # _assert_nonempty_source must NOT be reached with a degraded dataset: no empty
    # subset may be presented as a complete figure.
    assert nonempty_calls["n"] == 0


def test_requester_pays_refusal_message_names_source_flag_and_opt_in_path():
    source = sourceconfig.EffectiveSource(
        cfg_key="pixel_area",
        source_kind="s3",
        location="s3://bucket/pixel_area.zarr",
        location_origin="config",
        requester_pays=False,
    )

    with pytest.raises(RuntimeError) as excinfo:
        sourceconfig.maybe_raise_requester_pays_refusal(
            RuntimeError("AccessDenied: Request has failed with status code 403"),
            source,
        )

    msg = str(excinfo.value)
    assert "pixel_area" in msg
    assert "s3://bucket/pixel_area.zarr" in msg
    assert "requester_pays" in msg
    assert "Enable requester_pays=true on this source" in msg


def test_effective_source_prefers_store_entry(tmp_path):
    cfg = _cfg(tmp_path, root="./data/current")
    store_path = Path(cfg.datasets.source_store_path)
    store_path.parent.mkdir(parents=True, exist_ok=True)
    store_path.write_text(
        json.dumps(
            {
                "sources": {
                    "pixel_area": {
                        "source_kind": "s3",
                        "location": "s3://store/bucket/pixel_area.zarr",
                        "requester_pays": False,
                    }
                }
            }
        ),
        encoding="utf-8",
    )

    effective = sourceconfig.effective_source(cfg, "pixel_area")
    assert effective.location == "s3://store/bucket/pixel_area.zarr"
    assert effective.location_origin == "store"
