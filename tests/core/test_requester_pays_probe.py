# SPDX-License-Identifier: Apache-2.0

"""Test connection's location leg sends the requester-pays header, and the echo says what was SENT.

The wizard's "WRI online" Test connection once failed "AccessDenied ... x-amz-request-payer: requester (sent)" on a
requester-pays bucket the same key reads. awscheck.check_location makes a RAW
`fs.call_s3("list_objects_v2", ...)`; s3fs 2026.7.0 adds its `req_kw` ({"RequestPayer": "requester"}) only in its own
high-level methods, never in a raw call_s3, so the request must carry the header itself, and the echo must report what
the request carried (not what the storage options say).

- a requester-pays source: the location request carries RequestPayer=requester (taken from the filesystem's own
   req_kw), a bucket that DENIES a list without it answers ok, and the echo is true because the request carried it.
- a source that does not opt in sends no RequestPayer, and the echo is false.
- end to end through the probe route, a real s3fs/botocore client and tests/fakes3.py with requester pays required,
   with s3fs's raw call_s3 fixed to the 2026.7.0 behaviour: the probe is ok and the echo equals the header the fake
   bucket actually received on the list.
No request reaches AWS: the first two stub the filesystem, the end-to-end case talks to the local fake S3.
"""

from __future__ import annotations

import pytest

from app.core import awscheck
from tests.core.test_dataset_source_core import BUCKET, _form, _probe, env, s3  # noqa: F401 - fixtures

pytestmark = pytest.mark.register


class _Denied(Exception):
    """A botocore-shaped ClientError: classify() reads the AWS code from `.response`."""

    def __init__(self, code: str):
        super().__init__(code)
        self.response = {"Error": {"Code": code, "Message": "Access Denied"}, "ResponseMetadata": {"HTTPStatusCode": 403, "HTTPHeaders": {}}}


class _Fs:
    """A stand-in S3 filesystem with s3fs 2026.7.0's raw call_s3: it passes ONLY the kwargs it is given (req_kw is
    not merged). The bucket denies a list that does not carry RequestPayer=requester."""

    def __init__(self, requester_pays: bool):
        self.req_kw = {"RequestPayer": "requester"} if requester_pays else {}
        self.calls: list[tuple[str, dict]] = []

    def call_s3(self, method: str, **kwargs):
        self.calls.append((method, dict(kwargs)))
        if kwargs.get("RequestPayer") != "requester":
            raise PermissionError("denied") from _Denied("AccessDenied")
        return {"KeyCount": 1, "Contents": [{"Key": "zarrs/x.zarr/zarr.json"}], "ResponseMetadata": {"HTTPHeaders": {"x-amz-bucket-region": "us-east-1"}}}


@pytest.fixture
def stub_fs(monkeypatch):
    made: dict[str, _Fs] = {}

    def url_to_fs(location, **storage_options):
        made["fs"] = _Fs(storage_options.get("requester_pays") is True)
        return made["fs"], location.removeprefix("s3://")

    monkeypatch.setattr("fsspec.core.url_to_fs", url_to_fs)
    return made


def test_requester_pays_list_carries_the_header_and_answers_ok(stub_fs):
    loc = awscheck.check_location("s3://luc-rp/zarrs/intdist.date_conf.v1.zarr", {"requester_pays": True})
    [(method, sent)] = stub_fs["fs"].calls
    assert method == "list_objects_v2"
    assert sent == {"Bucket": "luc-rp", "Prefix": "zarrs/intdist.date_conf.v1.zarr/", "MaxKeys": 1, "RequestPayer": "requester"}
    assert loc["ok"] is True and loc["outcome"] == "ok"
    assert loc["request_payer_sent"] is True


def test_a_source_without_requester_pays_sends_no_request_payer(stub_fs):
    loc = awscheck.check_location("s3://luc-rp/zarrs/intdist.date_conf.v1.zarr", {"requester_pays": False})
    [(_method, sent)] = stub_fs["fs"].calls
    assert "RequestPayer" not in sent
    # the bucket denies it: the header was NOT sent, so this is the app's own refusal, and the echo says so
    assert loc["ok"] is False and loc["outcome"] == "gate2_requester_pays_disabled" and loc["aws_error_code"] == "AccessDenied"
    assert loc["request_payer_sent"] is False


def _raw_call_s3_as_2026_7(monkeypatch) -> None:
    """Fix the RAW call_s3 to s3fs 2026.7.0's behaviour (only the given kwargs, req_kw not merged; later s3fs merges
    it). Only the raw sync entry point changes: s3fs's own high-level reads (the zarr open) go through _call_s3 and
    keep the installed version's requester-pays handling."""
    import s3fs

    original = s3fs.S3FileSystem.call_s3

    def call_s3(self, method, *akwarglist, **kwargs):
        saved, self.req_kw = self.req_kw, {}
        try:
            return original(self, method, *akwarglist, **kwargs)
        finally:
            self.req_kw = saved

    monkeypatch.setattr(s3fs.S3FileSystem, "call_s3", call_s3)


def _list_requests(server) -> list[dict]:
    return [r for r in server.requests if r.get("service") == "s3" and r["method"] == "GET" and "list-type=2" in r["path"]]


@pytest.mark.parametrize("rp", [True, False])
def test_probe_route_echo_equals_the_header_the_bucket_received(env, monkeypatch, rp):
    _raw_call_s3_as_2026_7(monkeypatch)
    server = env["server"]
    server.requester_pays_required = rp
    n = len(_list_requests(server))
    res = _probe(env, _form(f"s3://{BUCKET}/zarrs/pixel.area.v1.zarr", rp=rp))
    lists = _list_requests(server)[n:]
    assert lists, "the location leg made no ListObjectsV2"
    first = lists[0]
    assert res["outcome"] == "ok", res
    assert first["request_payer"] == ("requester" if rp else None)
    assert res["request_payer_sent"] is (first["request_payer"] == "requester")


def test_no_location_request_made_echoes_none_not_a_claim(env, monkeypatch):
    """When the filesystem cannot be built, no list request is made, so the echo asserts nothing
    (None) rather than "not sent"; the bucket received no list."""

    def url_to_fs(location, **storage_options):
        raise ValueError("cannot build the filesystem")

    monkeypatch.setattr("fsspec.core.url_to_fs", url_to_fs)
    server = env["server"]
    n = len(_list_requests(server))
    res = _probe(env, _form(f"s3://{BUCKET}/zarrs/pixel.area.v1.zarr"))
    assert res["outcome"] != "ok"
    assert _list_requests(server)[n:] == []
    assert res.get("request_payer_sent") is None  # the response omits None fields
