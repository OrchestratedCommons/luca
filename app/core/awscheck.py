# SPDX-License-Identifier: Apache-2.0

"""The two independent AWS checks behind a dataset source card.

1. `check_credentials` — STS GetCallerIdentity: "is this key pair valid". A different AWS service, not a bucket
   request, not requester-pays, not billed; it answers the principal and the account's LAST FOUR digits only.
2. `check_location` — ONE ListObjectsV2 (MaxKeys=1) of the store root through the same s3fs client the reads use:
   "does THIS bucket/prefix answer this credential, in this region, with requester-pays as set". Billed on a
   requester-pays bucket (the `$` of Test connection).

Every failure NAMES its cause from the AWS error code carried by the botocore ClientError (s3fs keeps it as the
translated exception's __cause__); nothing renders or logs exception text, which can echo a credential.
"""

from __future__ import annotations

import logging
from typing import Literal

from app.config import AppConfig
from app.core import sourceconfig, secretstore

logger = logging.getLogger(__name__)

Cause = Literal["credentials", "location", "region", "permission", "no_credential", "network", "timed_out", "aws_error"]

CREDENTIAL_CODES = frozenset({
    "InvalidAccessKeyId", "SignatureDoesNotMatch", "InvalidClientTokenId", "InvalidToken", "ExpiredToken",
    "TokenRefreshRequired", "UnrecognizedClientException", "AuthFailure", "InvalidSecurity",
})
LOCATION_CODES = frozenset({"NoSuchBucket", "NoSuchKey", "404", "NotFound"})
REGION_CODES = frozenset({"PermanentRedirect", "AuthorizationHeaderMalformed", "IllegalLocationConstraintException", "301"})
PERMISSION_CODES = frozenset({"AccessDenied", "AllAccessDisabled", "403", "Forbidden", "AccountProblem", "InvalidPayer"})
_NO_CREDENTIAL_TYPES = frozenset({"NoCredentialsError", "PartialCredentialsError"})


def aws_error(exc: BaseException) -> tuple[str | None, dict[str, str], dict[str, str]]:
    """(error code, response headers, the Error dict) of the first botocore-shaped error in the exception chain."""
    seen: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        response = getattr(cur, "response", None)
        if isinstance(response, dict) and isinstance(response.get("Error"), dict):
            error = {k: str(v) for k, v in response["Error"].items() if isinstance(v, (str, int))}
            headers = (response.get("ResponseMetadata") or {}).get("HTTPHeaders") or {}
            code = error.get("Code") or str((response.get("ResponseMetadata") or {}).get("HTTPStatusCode") or "") or None
            return (code, {str(k).lower(): str(v) for k, v in headers.items()}, error)
        cur = cur.__cause__ or cur.__context__
    return (None, {}, {})


def _type_names(exc: BaseException) -> set[str]:
    names: set[str] = set()
    seen: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        names.update(t.__name__ for t in type(cur).__mro__)
        cur = cur.__cause__ or cur.__context__
    return names


def classify(exc: BaseException) -> tuple[Cause, str | None, dict[str, str], dict[str, str]]:
    """(cause, AWS error code or None, headers, Error dict). A code outside every known set is `aws_error`, NAMED by
    its code — never guessed into a cause; a failure with no code and no transport shape is `aws_error` too."""
    if isinstance(exc, sourceconfig.ProbeTimedOut):
        return ("timed_out", None, {}, {})
    code, headers, error = aws_error(exc)
    if code in CREDENTIAL_CODES:
        return ("credentials", code, headers, error)
    if code in LOCATION_CODES:
        return ("location", code, headers, error)
    if code in REGION_CODES:
        return ("region", code, headers, error)
    if code in PERMISSION_CODES:
        return ("permission", code, headers, error)
    if code:
        return ("aws_error", code, headers, error)
    names = _type_names(exc)
    if names & _NO_CREDENTIAL_TYPES:
        return ("no_credential", None, {}, {})
    if "EndpointConnectionError" in names or "ConnectTimeoutError" in names or sourceconfig._looks_like_network_or_endpoint(exc):  # noqa: SLF001
        return ("network", None, {}, {})
    return ("aws_error", None, {}, {})


# ── 1. Check credentials — STS GetCallerIdentity ─────────────────────────────────────────────────────────────────

def _sts_client(cfg: AppConfig, username: str, secret: str, token: str | None):
    import botocore.session
    from botocore.config import Config

    timeout = float(cfg.security.probe_timeout_s)
    session = botocore.session.Session()
    return session.create_client(
        "sts",
        region_name=cfg.datasets.upstream.region,
        endpoint_url=cfg.security.sts_endpoint_url or None,
        aws_access_key_id=username,
        aws_secret_access_key=secret,
        aws_session_token=token,
        config=Config(retries={"max_attempts": 1}, connect_timeout=timeout, read_timeout=timeout),
    )


def check_credentials(cfg: AppConfig, *, username: str, secret: str, token: str | None = None) -> dict:
    """One STS GetCallerIdentity with the given pair. Returns {valid, outcome, aws_error_code, principal,
    account_last4}; the account id is reduced to its last four digits here and never leaves this function whole."""

    def _call() -> dict:
        return _sts_client(cfg, username, secret, token).get_caller_identity()

    try:
        resp = sourceconfig.run_probe_leg(_call, timeout_s=max(float(cfg.security.probe_timeout_s), 0.05))
    except Exception as exc:  # noqa: BLE001 - classified, never rendered
        # A credential error from the STS call means the key in use (typed or from the chain) is
        # stale: drop the cached credential-manager read so the next resolve re-reads it.
        secretstore.invalidate_credential_cache_on_auth_error(exc)
        cause, code, _h, _e = classify(exc)
        outcome = {"credentials": "credentials", "network": "unreachable", "timed_out": "timed_out", "no_credential": "no_credential"}.get(cause, "aws_error")
        logger.warning("credential check classified outcome=%s code=%s exc_type=%s", outcome, code, type(exc).__name__)
        return {"valid": False, "outcome": outcome, "aws_error_code": code, "principal": None, "account_last4": None}
    account = str(resp.get("Account") or "")
    arn = str(resp.get("Arn") or "")
    # arn:aws:iam::<account>:user/<name> -> "user/<name>" (the principal; the account id is dropped)
    principal = arn.split(":", 5)[5] if arn.count(":") >= 5 else None
    return {"valid": True, "outcome": "ok", "aws_error_code": None, "principal": principal, "account_last4": account[-4:] or None}


# ── 2. The location leg of Test connection — one ListObjectsV2 of the store root ─────────────────────────────────

def check_location(location: str, storage_options: dict) -> dict:
    """ONE ListObjectsV2 (MaxKeys=1) of the store root through s3fs (the reads' client, the reads' options).
    Returns {ok, outcome, detail_code, aws_error_code, bucket_region, request_payer_sent}; an AWS refusal of the
    request is classified here (location_failure), because only this function knows what the request carried.
    `request_payer_sent` is read from the request's own kwargs, never from the options. The caller bounds it with
    run_probe_leg; a failure BEFORE the request (building the filesystem) still raises."""
    import fsspec

    fs, path = fsspec.core.url_to_fs(location, **storage_options)
    bucket, _, prefix = path.partition("/")
    prefix = prefix.strip("/")
    # s3fs adds its req_kw ({"RequestPayer": "requester"} when requester pays is on) only in its own high-level
    # methods, not in a raw call_s3 (2026.7.0); take it from the filesystem so the list and the reads never diverge
    kwargs = {"Bucket": bucket, "Prefix": f"{prefix}/" if prefix else "", "MaxKeys": 1, **(getattr(fs, "req_kw", None) or {})}
    payer_sent = kwargs.get("RequestPayer") == "requester"
    try:
        resp = fs.call_s3("list_objects_v2", **kwargs)
    except Exception as exc:  # noqa: BLE001 - classified, never rendered
        # An AWS credential refusal of THIS request is classified HERE into a returned dict, so a
        # caller's `except` around check_location never sees it. This function is the probe's first
        # leg (and the reads' own instrument), so it routes its classified credential failure through
        # the one shared helper; otherwise a rotated key keeps being served from the cached
        # credential-manager read for the whole success TTL.
        secretstore.invalidate_credential_cache_on_auth_error(exc)
        loc = location_failure(exc, requester_pays=payer_sent)
        logger.warning("location check classified outcome=%s code=%s exc_type=%s", loc["outcome"], loc["aws_error_code"], type(exc).__name__)
        return {**loc, "request_payer_sent": payer_sent}
    headers = {str(k).lower(): str(v) for k, v in ((resp.get("ResponseMetadata") or {}).get("HTTPHeaders") or {}).items()}
    bucket_region = headers.get("x-amz-bucket-region")
    if int(resp.get("KeyCount") or 0) == 0 and not resp.get("Contents"):
        return {"ok": False, "outcome": "location_not_found", "detail_code": "no_objects_at_prefix", "aws_error_code": None, "bucket_region": bucket_region, "request_payer_sent": payer_sent}
    return {"ok": True, "outcome": "ok", "detail_code": "ok", "aws_error_code": None, "bucket_region": bucket_region, "request_payer_sent": payer_sent}


def location_failure(exc: BaseException, *, requester_pays: bool) -> dict:
    """The probe outcome for a failed location leg, by cause (the caller then skips the zarr open).
    `requester_pays` is whether the failed request CARRIED the header, not what the options asked for."""
    cause, code, headers, error = classify(exc)
    bucket_region = headers.get("x-amz-bucket-region") or error.get("Region") or None
    outcome = {
        "credentials": "gate1_invalid_credential",
        "location": "location_not_found",
        "region": "region_mismatch",
        "no_credential": "gate1_no_credential",
        "network": "unreachable",
        "timed_out": "timed_out",
        "aws_error": "aws_error",
    }.get(cause)
    if cause == "permission":
        # AccessDenied without the requester-pays header is our own requester-pays check (the app did not declare the charge);
        # with it sent the key is valid but not allowed to read this bucket
        outcome = "permission_denied" if requester_pays else "gate2_requester_pays_disabled"
    return {"ok": False, "outcome": outcome or "aws_error", "detail_code": code or cause, "aws_error_code": code, "bucket_region": bucket_region}
