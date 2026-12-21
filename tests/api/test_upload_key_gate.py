# SPDX-License-Identifier: Apache-2.0
"""The add-location key gate: with WRI online in force and no AWS key, readiness says so and submit is refused by name.

The gate is a read-only origin check, never an STS or S3 call. A local mapping of every main dataset needs no key,
and a blocked credential chain ("could not look") is not "absent", so it stays permissive.
"""

from __future__ import annotations

import json
import logging
import sys

import duckdb
import pytest
from fastapi.testclient import TestClient

import app.ingest as ingest
from app.api import deps
from app.api.main import create_app
from app.config import (
    AppConfig,
    AsyncUploadConfig,
    DatasetConfig,
    IngestConfig,
    OutputConfig,
    SecurityConfig,
)
from app.core import secretstore, sourceconfig
from app.core.datasets import _DATASET_KEYS
from app.results import schema as result_schema
from tests.fakekeys import aws_access_key_id, aws_secret_access_key

pytestmark = pytest.mark.register

_ORIGINAL_GET_CONFIG = deps.get_config


def _geojson(n: int) -> bytes:
    features = [
        {
            "type": "Feature",
            "properties": {"Location_Name": f"L{i + 1}"},
            "geometry": {"type": "Point", "coordinates": [i + 1, i + 1]},
        }
        for i in range(n)
    ]
    return json.dumps({"type": "FeatureCollection", "features": features}).encode("utf-8")


def _client(tmp_path, monkeypatch, *, mapping: str):
    tmp_path.mkdir(parents=True, exist_ok=True)
    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    root = tmp_path / "data" / "current"
    if mapping == "local":
        uris = {}
        for cfg_key in _DATASET_KEYS:
            folder = root / f"{cfg_key}.zarr"
            folder.mkdir(parents=True)
            uris[cfg_key] = str(folder)
    elif mapping == "s3":
        uris = {cfg_key: f"s3://wri/{cfg_key}.zarr" for cfg_key in _DATASET_KEYS}
    else:
        uris = {cfg_key: f"{{root}}/{cfg_key}.zarr" for cfg_key in _DATASET_KEYS}

    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(root),
            uris=uris,
            source_store_path=str(tmp_path / "source_config.json"),
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(
            upload_enabled=True,
            async_upload=AsyncUploadConfig(enabled=True, job_sweep_interval_s=0),
        ),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
            state_dir=str(tmp_path / "state"),
            docker_secrets_dir=str(tmp_path / "run-secrets"),
            cred_resolver_cache_s=0,
            cred_resolver_success_cache_s=0,
        ),
    )

    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    app = create_app()
    app.dependency_overrides[_ORIGINAL_GET_CONFIG] = lambda: cfg
    app.state.async_uploads_ok = True
    return TestClient(app), cfg


def _no_worker(monkeypatch) -> None:
    """A submitted job is accepted; the background worker is not this unit's subject.

    The WRI list check is the rerun check's own subject elsewhere; here the fabricated s3:// paths have no server,
    so the key gate's accept path is tested without a remote read.
    """
    monkeypatch.setattr(ingest, "run_upload_job", lambda *args, **kwargs: None)
    monkeypatch.setattr(ingest.rerun, "check_wri_list", lambda *args, **kwargs: None)


def _readiness(client: TestClient) -> dict:
    response = client.get("/api/uploads/readiness")
    assert response.status_code == 200, response.text
    return response.json()


def _assert_ready(ready: dict) -> None:
    assert {k: ready[k] for k in ("ready", "code", "dataset")} == {"ready": True, "code": None, "dataset": None}
    assert "list_checked_at" in ready and "setup" in ready
    assert "list_check_cost" not in ready and "follow_candidates" not in ready


def _submit(client: TestClient):
    return client.post(
        "/api/uploads",
        files={"file": ("one.geojson", _geojson(1), "application/geo+json")},
    )


def test_ambient_chain_has_no_network_provider(tmp_path, monkeypatch):
    """The ambient probe asks botocore's chain with both network providers removed, even when a container URI is set."""
    from botocore import credentials

    calls: list[str] = []

    def _network(provider, *args, **kwargs):
        calls.append(type(provider).__name__)
        raise AssertionError("the ambient probe asked a network credential provider")

    monkeypatch.setattr(credentials.ContainerProvider, "load", _network)
    monkeypatch.setattr(credentials.InstanceMetadataProvider, "load", _network)
    monkeypatch.setenv("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI", "/v2/credentials/synthetic")
    monkeypatch.setenv("HOME", str(tmp_path / "home"))

    assert sourceconfig._aws_ambient_source_present() is False
    assert calls == []


def test_submit_refused_without_key(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch, mapping="s3")

    ready = _readiness(client)
    assert ready["ready"] is False
    assert ready["code"] == "DATASETS_KEY_MISSING"
    assert ready["dataset"] == "pixel_area"

    created: list[object] = []
    monkeypatch.setattr(ingest, "create_job", lambda *args, **kwargs: created.append(kwargs))

    response = _submit(client)
    assert response.status_code == 409, response.text
    body = response.json()
    assert body["code"] == "DATASETS_KEY_MISSING"
    assert body["dataset"] == "pixel_area"
    assert "job_id" not in body
    assert created == []


def test_ready_with_key_or_local(tmp_path, monkeypatch):
    _no_worker(monkeypatch)

    # A stored key answers for the shared S3 credential.
    client, cfg = _client(tmp_path / "stored", monkeypatch, mapping="s3")
    secretstore.store_credential("dataset_source_s3", "SYNTH-SECRET-0001", "SYNTH-ID-0001", cfg)
    _assert_ready(_readiness(client))
    assert _submit(client).status_code == 202
    secretstore.invalidate_credential_cache()

    # A local mapping of every main dataset asks for no key at all.
    client, _cfg = _client(tmp_path / "local", monkeypatch, mapping="local")
    _assert_ready(_readiness(client))
    assert _submit(client).status_code == 202

    # A container credential URI alone is not an ambient source the gate asks: it reads missing.
    monkeypatch.setenv("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI", "/v2/credentials/synthetic")
    client, _cfg = _client(tmp_path / "container", monkeypatch, mapping="s3")
    ready = _readiness(client)
    assert ready["ready"] is False
    assert ready["code"] == "DATASETS_KEY_MISSING"
    assert _submit(client).status_code == 409


def test_blocked_credential_is_not_missing(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch, mapping="s3")

    def _blocked(provider, cfg):
        raise secretstore.CredentialSourceBlocked(provider, "env", "could_not_look")

    monkeypatch.setattr(secretstore, "resolve_credential", _blocked)

    response = client.get("/api/uploads/readiness")
    assert response.status_code == 200, response.text
    assert response.json()["ready"] is True


def test_all_local_needs_no_key(tmp_path, monkeypatch):
    _no_worker(monkeypatch)
    client, _cfg = _client(tmp_path, monkeypatch, mapping="local")

    _assert_ready(_readiness(client))
    assert _submit(client).status_code == 202


def test_fresh_install_default_needs_key(tmp_path, monkeypatch):
    """Missing local folders with no explicit source are a fresh install's WRI online, not local data."""
    client, _cfg = _client(tmp_path, monkeypatch, mapping="default")

    ready = _readiness(client)
    assert ready["ready"] is False
    assert ready["code"] == "DATASETS_KEY_MISSING"
    assert ready["dataset"] in _DATASET_KEYS

    response = _submit(client)
    assert response.status_code == 409, response.text
    body = response.json()
    assert body["code"] == "DATASETS_KEY_MISSING"
    assert body["dataset"] in _DATASET_KEYS


def test_instance_role_only_host_reads_missing(tmp_path, monkeypatch):
    """A host whose only AWS access is an instance role reads missing: the gate asks no network provider, so that
    host must enter a key in Settings."""
    client, _cfg = _client(tmp_path / "host", monkeypatch, mapping="s3")

    ready = _readiness(client)
    assert ready["ready"] is False
    assert ready["code"] == "DATASETS_KEY_MISSING"
    assert _submit(client).status_code == 409


def test_config_without_credentials_is_not_a_source(tmp_path, monkeypatch):
    """A config file that only sets region and output names no credential, so the key is still missing."""
    scratch = tmp_path / "aws"
    scratch.mkdir()
    (scratch / "config").write_text("[default]\nregion = us-east-1\noutput = json\n", encoding="utf-8")
    monkeypatch.setenv("AWS_CONFIG_FILE", str(scratch / "config"))
    client, _cfg = _client(tmp_path / "data", monkeypatch, mapping="s3")

    ready = _readiness(client)
    assert ready["ready"] is False
    assert ready["code"] == "DATASETS_KEY_MISSING"


def test_config_with_a_credential_provider_is_a_source(tmp_path, monkeypatch):
    """A config file that names a key pair is not "no key": the chain yields it and the gate stays permissive."""
    scratch = tmp_path / "aws"
    scratch.mkdir()
    (scratch / "config").write_text(
        "[default]\n"
        f"aws_access_key_id = {aws_access_key_id('n1-config')}\n"
        f"aws_secret_access_key = {aws_secret_access_key('n1-config')}\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("AWS_CONFIG_FILE", str(scratch / "config"))
    client, _cfg = _client(tmp_path / "data", monkeypatch, mapping="s3")

    _assert_ready(_readiness(client))


def test_failing_credential_process_is_not_missing(tmp_path, monkeypatch, caplog):
    """A chain that raises is "could not look", not "absent": the gate stays permissive and logs a warning."""
    scratch = tmp_path / "aws"
    scratch.mkdir()
    failing = tmp_path / "failing_credential_process.py"
    failing.write_text("import sys\nsys.exit(1)\n", encoding="utf-8")
    (scratch / "config").write_text(
        f'[default]\ncredential_process = "{sys.executable}" "{failing}"\n', encoding="utf-8"
    )
    monkeypatch.setenv("AWS_CONFIG_FILE", str(scratch / "config"))
    client, _cfg = _client(tmp_path / "data", monkeypatch, mapping="s3")
    caplog.set_level(logging.WARNING, logger="app.core.sourceconfig")

    _assert_ready(_readiness(client))
    assert any(
        record.name == "app.core.sourceconfig"
        and record.levelno == logging.WARNING
        and "treating the key as unknown" in record.getMessage()
        for record in caplog.records
    )


def test_blocked_chain_is_logged(tmp_path, monkeypatch, caplog):
    """A credential chain that could not look stays permissive, and the error is not swallowed silently."""
    client, _cfg = _client(tmp_path, monkeypatch, mapping="s3")

    def _raise(provider, cfg):
        raise RuntimeError("credential chain could not look")

    monkeypatch.setattr(secretstore, "resolve_credential", _raise)
    caplog.set_level(logging.WARNING, logger="app.core.sourceconfig")

    assert _readiness(client)["ready"] is True
    assert "credential chain could not look" in caplog.text
    assert any(record.exc_info for record in caplog.records)


def test_source_error_not_swallowed(tmp_path, monkeypatch):
    """An error outside the credential chain is not a 'could not look': it propagates."""
    _test_client, cfg = _client(tmp_path, monkeypatch, mapping="s3")

    def _raise(cfg, cfg_key):
        raise RuntimeError("effective source broke")

    monkeypatch.setattr(sourceconfig, "effective_source", _raise)

    with pytest.raises(RuntimeError, match="effective source broke"):
        sourceconfig.wri_key_missing(cfg)
