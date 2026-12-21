# SPDX-License-Identifier: Apache-2.0

"""The source connection probe endpoints: classification, requester-pays gates, timeouts and no echo of secrets."""

import logging

from tests.api.test_api_settings import (  # noqa: F401
    _KEY_ID,
    _probe_s3_source,
    settings_client_with_sources,
)


def test_probe_unknown_key_returns_404(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    resp = client.post("/api/settings/sources/not-a-real-key/probe")
    assert resp.status_code == 404


def test_probe_network_outage_is_unreachable_at_api(settings_client_with_sources, monkeypatch):
    # A network outage with no explicit credential (origin=ambient) must be
    # reported as unreachable (neither gate), never as "add an access key ID and secret".
    client, _cfg = settings_client_with_sources
    _probe_s3_source(client, "pixel_area", requester_pays=False)

    def _fail(*_args, **_kwargs):
        raise OSError("connection refused")

    monkeypatch.setattr("xarray.open_zarr", _fail)
    resp = client.post("/api/settings/sources/pixel_area/probe")
    assert resp.status_code == 200
    body = resp.json()
    assert body["outcome"] == "unreachable"
    assert body["gate"] == "none"
    assert body["credential_origin"] == "ambient"
    assert body["credential_configured"] is False
    assert body["source_kind"] == "s3"
    assert body["detail_code"] == "unreachable"


def test_probe_lazy_access_denied_in_assertion_names_gate(settings_client_with_sources, monkeypatch):
    # Zarr opens lazily, so the real AccessDenied surfaces at the nonempty assertion.
    # It must NAME the gate (gate2 here, requester-pays off), never a generic "bad store".
    client, _cfg = settings_client_with_sources
    _probe_s3_source(client, "pixel_area", requester_pays=False, username=_KEY_ID, secret="SECRET")

    monkeypatch.setattr("xarray.open_zarr", lambda *_a, **_k: object())  # lazy handle opens

    def _denied(*_args, **_kwargs):
        raise RuntimeError("AccessDenied: Request has failed with status code 403")

    monkeypatch.setattr("app.core.datasets._assert_nonempty_source", _denied)
    resp = client.post("/api/settings/sources/pixel_area/probe")
    assert resp.status_code == 200
    body = resp.json()
    assert body["outcome"] == "gate2_requester_pays_disabled"
    assert body["gate"] == "2"
    assert body["detail_code"] == "gate2_requester_pays_disabled"


def test_probe_lazy_network_in_assertion_is_unreachable(settings_client_with_sources, monkeypatch):
    client, _cfg = settings_client_with_sources
    _probe_s3_source(client, "pixel_area", requester_pays=False, username=_KEY_ID, secret="SECRET")

    monkeypatch.setattr("xarray.open_zarr", lambda *_a, **_k: object())

    def _reset(*_args, **_kwargs):
        raise ConnectionError("connection reset")

    monkeypatch.setattr("app.core.datasets._assert_nonempty_source", _reset)
    resp = client.post("/api/settings/sources/pixel_area/probe")
    assert resp.status_code == 200
    assert resp.json()["outcome"] == "unreachable"
    assert resp.json()["gate"] == "none"


def test_probe_genuine_empty_store_in_assertion_is_not_a_zarr_store(settings_client_with_sources, monkeypatch):
    client, _cfg = settings_client_with_sources
    _probe_s3_source(client, "pixel_area", requester_pays=False, username=_KEY_ID, secret="SECRET")

    monkeypatch.setattr("xarray.open_zarr", lambda *_a, **_k: object())

    def _empty(*_args, **_kwargs):
        raise RuntimeError("zarr-v3 source read returned no data for ds_key='pixel_area_zarr'")

    monkeypatch.setattr("app.core.datasets._assert_nonempty_source", _empty)
    resp = client.post("/api/settings/sources/pixel_area/probe")
    assert resp.status_code == 200
    assert resp.json()["outcome"] == "not_a_zarr_store"
    assert resp.json()["gate"] == "none"


def test_probe_hang_returns_classified_timeout_within_bound(settings_client_with_sources, monkeypatch):
    # Point the probe at a HUNG endpoint (never responds within
    # the bound) and assert it returns a CLASSIFIED failure (timed_out) WITHIN the bound —
    # never an unbounded wait and never silence. The bound is CONFIGURABLE (probe_timeout_s).
    import time

    client, cfg = settings_client_with_sources
    _probe_s3_source(client, "pixel_area", requester_pays=False, username=_KEY_ID, secret="SECRET")

    cfg.security.probe_timeout_s = 0.3  # small explicit deadline read at use time

    def _hung(*_args, **_kwargs):
        # A blackholed/hung endpoint: blocks far longer than the bound.
        time.sleep(5)
        return object()

    monkeypatch.setattr("xarray.open_zarr", _hung)
    monkeypatch.setattr("app.core.datasets._assert_nonempty_source", lambda *a, **k: None)

    start = time.monotonic()
    resp = client.post("/api/settings/sources/pixel_area/probe")
    elapsed = time.monotonic() - start

    assert resp.status_code == 200
    body = resp.json()
    assert body["outcome"] == "timed_out"
    assert body["gate"] == "none"
    assert body["detail_code"].startswith("timed_out_at_")
    # Must return WITHIN the bound (+ small margin), not after the 5s hang.
    assert elapsed < 2.0, f"probe blocked {elapsed:.2f}s instead of returning timed_out"


def test_probe_ok_and_not_a_zarr_store(settings_client_with_sources, monkeypatch):
    client, _cfg = settings_client_with_sources
    _probe_s3_source(client, "pixel_area", requester_pays=False, username=_KEY_ID, secret="SECRET")

    def _ok(*_args, **_kwargs):
        return object()

    monkeypatch.setattr("xarray.open_zarr", _ok)

    # nonempty assertion passes -> ok
    monkeypatch.setattr("app.core.datasets._assert_nonempty_source", lambda *a, **k: None)
    ok_resp = client.post("/api/settings/sources/pixel_area/probe")
    assert ok_resp.status_code == 200
    assert ok_resp.json()["outcome"] == "ok"
    assert ok_resp.json()["gate"] == "none"

    # nonempty assertion fails -> not_a_zarr_store, still neither gate
    def _empty(*_args, **_kwargs):
        raise ValueError("store is empty")

    monkeypatch.setattr("app.core.datasets._assert_nonempty_source", _empty)
    empty_resp = client.post("/api/settings/sources/pixel_area/probe")
    assert empty_resp.status_code == 200
    assert empty_resp.json()["outcome"] == "not_a_zarr_store"
    assert empty_resp.json()["gate"] == "none"


def test_probe_two_gates_same_source_flag_only(settings_client_with_sources, monkeypatch):
    client, _cfg = settings_client_with_sources

    def _denied(*_args, **_kwargs):
        raise RuntimeError("AccessDenied: Request has failed with status code 403")

    monkeypatch.setattr("xarray.open_zarr", _denied)

    # Gate 2: requester_pays off.
    _probe_s3_source(client, "pixel_area", requester_pays=False, username=_KEY_ID, secret="SECRET")
    off = client.post("/api/settings/sources/pixel_area/probe").json()
    assert off["outcome"] == "gate2_requester_pays_disabled"
    assert off["gate"] == "2"

    # Gate 1: SAME source, ONLY the flag changed to on.
    _probe_s3_source(client, "pixel_area", requester_pays=True, username=_KEY_ID, secret="SECRET")
    on = client.post("/api/settings/sources/pixel_area/probe").json()
    assert on["outcome"] == "gate1_unauthorized"
    assert on["gate"] == "1"

    # The two must NEVER return the same value, and neither is a generic error.
    assert on["outcome"] != off["outcome"]
    assert "unauthorized" not in off["outcome"]


def test_probe_and_all_endpoints_never_echo_sentinel(
    settings_client_with_sources, caplog, capsys, monkeypatch, tmp_path
):
    import logging

    from app.core import secretstore as _secretstore

    client, cfg = settings_client_with_sources
    secret = "SENTINEL-SECRET-DO-NOT-ECHO"
    access_key = "SENTINEL-ACCESS-KEY-DO-NOT-ECHO"

    # Driver error whose rendered message CONTAINS the sentinel secret: if the probe ever
    # put exception text in the response this would leak (it must be impossible).
    def _driven_open(*_args, **_kwargs):
        raise RuntimeError(f"AccessDenied: {secret}: 403")

    monkeypatch.setattr("xarray.open_zarr", _driven_open)

    with caplog.at_level(logging.DEBUG):
        put_resp = _probe_s3_source(
            client, "pixel_area", requester_pays=False, username=access_key, secret=secret
        )
        get_resp = client.get("/api/settings/sources")
        probe_resp = client.post("/api/settings/sources/pixel_area/probe")
        unknown_resp = client.post("/api/settings/sources/nope/probe")

    assert put_resp.status_code == 200
    assert get_resp.status_code == 200
    assert probe_resp.status_code == 200
    assert unknown_resp.status_code == 404

    # The sentinel secret appears in NONE of the response bodies, nor in any 4xx/5xx detail, nor in
    # captured logs / stdio. The ACCESS KEY ID is an identifier and IS carried by the source item
    # (PUT result + GET) so the page can show which ID is in use, unmasked; it still never reaches
    # the probe responses or the logs.
    for resp in (put_resp, get_resp, probe_resp, unknown_resp):
        assert secret not in resp.text, f"secret leaked in {resp.request.method} {resp.request.url}"
    for resp in (probe_resp, unknown_resp):
        assert access_key not in resp.text, f"access key leaked in {resp.request.method} {resp.request.url}"
    for resp in (put_resp, get_resp):
        assert access_key in resp.text, f"V36 B5: the access key ID must ride {resp.request.method} {resp.request.url}"

    logged = "\n".join(r.getMessage() for r in caplog.records)
    assert secret not in logged
    assert access_key not in logged
    captured = capsys.readouterr()
    assert secret not in captured.out and secret not in captured.err
    assert access_key not in captured.out and access_key not in captured.err

    # The probe response carries no exception-derived field; the driver error's
    # message (containing the secret) never reached the body, only the stable token.
    probe = probe_resp.json()
    assert probe["outcome"] == "gate2_requester_pays_disabled"
    assert probe["gate"] == "2"
    assert probe["detail_code"] == "gate2_requester_pays_disabled"
    assert secret not in probe_resp.text

    # Positive control (non-vacuity): the access-key sentinel was genuinely stored and
    # is returned by the store's own owner channel, proving the substring search would find
    # it if any response echoed it. The search-is-real also holds on the HTTP payloads.
    stored_secret, stored_username = _secretstore.get_credential("dataset_source_s3", cfg)
    # For dataset_source_s3 the secret is the api_key half and the access-key-id is the
    # username half: both sentinels were genuinely persisted, so a search over the store's
    # own owner channel WOULD find them (the HTTP assertions above are therefore not vacuous).
    assert stored_secret == secret
    assert stored_username == access_key
    assert access_key in f"stored-username={stored_username}"
    assert secret in f"stored-secret={stored_secret}"
    assert "pixel_area" in get_resp.text
    assert "gate2_requester_pays_disabled" in probe_resp.text
    assert "pixel_area" in probe_resp.text


def test_wire_state_carrier_is_typed_and_reserves_empty_meanings():
    """The result-surface wire-state is a TYPED enum that RESERVES out_of_coverage / sub_pixel BESIDE
    the gate states. Only the gate states are populated; the two reserved values must be present but
    carry no discrimination logic (they are simply accepted as legal values, never produced)."""
    from app.api import schemas
    from app.api.schemas import LocationDetail, WireState

    # The field types reserve the two empty meanings alongside the gate states.
    args = set(WireState.__args__)
    assert {"Idle", "Requested", "Processing", "Complete", "Failed", "Stale"} <= args
    assert "out_of_coverage" in args
    assert "sub_pixel" in args

    # Gate states construct on the model (producers send raw gate-state strings).
    for s in ("Idle", "Complete", "Failed"):
        m = LocationDetail(
            location_id=1,
            total_area_ha=0,
            centroid_lat=None,
            centroid_lon=None,
            loss_by_year_sbtn={},
            loss_by_year_jrc={},
            drivers={},
            alert_area_ha=None,
            sbtn_alert_area_ha=None,
            jrc_alert_area_ha=None,
            window_start=None,
            alerts_wire_state=s,
            post2020_wire_state=s,
        )
        assert m.alerts_wire_state == s
        assert m.post2020_wire_state == s

    # The reserved values are legal wire-state values (so the shape exists), but no code path emits
    # them yet.
    carrier_definition = open(schemas.__file__, encoding="utf-8").read()
    assert "out_of_coverage" in carrier_definition
    assert "sub_pixel" in carrier_definition
