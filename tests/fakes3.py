# SPDX-License-Identifier: Apache-2.0

"""A MINIMAL S3-compatible read-only HTTP server for tests: HeadBucket, ListObjectsV2, HeadObject,
GetObject (with Range). Serves a directory tree as one bucket; every request is accepted regardless of the
Authorization header (so real `s3fs`/aiobotocore clients work with any dummy credential), and the
`x-amz-request-payer: requester` header is RECORDED so a test can assert requester-pays was declared.

Used by tests/core/test_source_download.py (in-process thread) and by tests/e2e/source-download.e2e.mjs through
`python -m tests.fakes3 <root> <port>`. No moto/boto3 in the environment; this is the dependency-free stand-in.

Opt-in AWS error shapes, so each named failure cause has a fixture (all OFF by default, so existing users
see the permissive server):
- `keys`: access key id -> "ok" | "invalid" (InvalidAccessKeyId / STS InvalidClientTokenId) | "bad_secret"
  (SignatureDoesNotMatch) | "denied" (AccessDenied). `strict_keys=True` makes an unknown key id "invalid".
- `bucket_region`: every response carries `x-amz-bucket-region`; a request SIGNED for another region is answered
  301 PermanentRedirect (the real S3 shape).
- `requester_pays_required`: a request without `x-amz-request-payer: requester` is answered 403 AccessDenied.
- STS `GetCallerIdentity` (POST, query protocol) for the same `keys`, answering account `sts_account`.
"""

from __future__ import annotations

import email.utils
import hashlib
import http.server
import os
import sys
import threading
import urllib.parse
from pathlib import Path
from xml.sax.saxutils import escape


class FakeS3Handler(http.server.BaseHTTPRequestHandler):
    server_version = "FakeS3/0.1"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # noqa: D401 - quiet
        if os.environ.get("FAKES3_VERBOSE"):
            super().log_message(fmt, *args)

    # ── helpers ──────────────────────────────────────────────────────────────────────────
    @property
    def root(self) -> Path:
        return self.server.root  # type: ignore[attr-defined]

    @property
    def bucket(self) -> str:
        return self.server.bucket  # type: ignore[attr-defined]

    def _record(self, service: str = "s3") -> None:
        payer = self.headers.get("x-amz-request-payer")
        # `bytes` = the response body length this server sent (0 for HEAD), an independent count for metering
        self._rec = {"method": self.command, "path": self.path, "request_payer": payer, "service": service, "bytes": 0}
        self.server.requests.append(self._rec)  # type: ignore[attr-defined]
        if payer == "requester":
            self.server.requester_pays_seen += 1  # type: ignore[attr-defined]

    def _signing(self) -> tuple[str | None, str | None]:
        """(access key id, signing region) from a SigV4 Authorization header."""
        auth = self.headers.get("Authorization") or ""
        marker = "Credential="
        if marker not in auth:
            return (None, None)
        scope = auth.split(marker, 1)[1].split(",", 1)[0].split("/")
        return (scope[0] or None, scope[2] if len(scope) > 2 else None)

    def _key_behavior(self, key_id: str | None) -> str:
        keys = self.server.keys  # type: ignore[attr-defined]
        if key_id in keys:
            return keys[key_id]
        return "invalid" if self.server.strict_keys else "ok"  # type: ignore[attr-defined]

    def _s3_error(self, status: int, code: str, message: str, headers: dict | None = None) -> None:
        body = f'<?xml version="1.0" encoding="UTF-8"?><Error><Code>{code}</Code><Message>{escape(message)}</Message></Error>'.encode()
        self._send(status, body, {"Content-Type": "application/xml", **(headers or {})})

    def _gate(self) -> bool:
        """Apply the opt-in error shapes; True when a response was sent (the request is answered)."""
        key_id, region = self._signing()
        behavior = self._key_behavior(key_id)
        if behavior == "invalid":
            self._s3_error(403, "InvalidAccessKeyId", "The AWS Access Key Id you provided does not exist in our records.")
            return True
        if behavior == "bad_secret":
            self._s3_error(403, "SignatureDoesNotMatch", "The request signature we calculated does not match the signature you provided.")
            return True
        bucket_region = self.server.bucket_region  # type: ignore[attr-defined]
        if bucket_region and region and region != bucket_region:
            self._s3_error(301, "PermanentRedirect", "The bucket you are attempting to access must be addressed using the specified endpoint.", {"x-amz-bucket-region": bucket_region})
            return True
        if behavior == "denied":
            self._s3_error(403, "AccessDenied", "Access Denied")
            return True
        if self.server.requester_pays_required and self.headers.get("x-amz-request-payer") != "requester":  # type: ignore[attr-defined]
            self._s3_error(403, "AccessDenied", "Access Denied")
            return True
        return False

    def end_headers(self) -> None:  # every response names the bucket's region, as S3 does
        if getattr(self.server, "bucket_region", None):
            self.send_header("x-amz-bucket-region", self.server.bucket_region)  # type: ignore[attr-defined]
        super().end_headers()

    def do_POST(self) -> None:  # noqa: N802 - STS GetCallerIdentity (query protocol)
        length = int(self.headers.get("Content-Length") or 0)
        form = dict(urllib.parse.parse_qsl(self.rfile.read(length).decode("utf-8")))
        self._record(service="sts")
        if form.get("Action") != "GetCallerIdentity":
            self._send(400, b"<ErrorResponse><Error><Code>InvalidAction</Code></Error></ErrorResponse>", {"Content-Type": "text/xml"})
            return
        key_id, _region = self._signing()
        behavior = self._key_behavior(key_id)
        if behavior in ("invalid", "bad_secret"):
            code, message = (
                ("InvalidClientTokenId", "The security token included in the request is invalid.")
                if behavior == "invalid"
                else ("SignatureDoesNotMatch", "The request signature we calculated does not match the signature you provided.")
            )
            body = (
                '<ErrorResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><Error><Type>Sender</Type>'
                f"<Code>{code}</Code><Message>{message}</Message></Error><RequestId>fake</RequestId></ErrorResponse>"
            ).encode()
            self._send(403, body, {"Content-Type": "text/xml"})
            return
        account = self.server.sts_account  # type: ignore[attr-defined]
        body = (
            '<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetCallerIdentityResult>'
            f"<Arn>arn:aws:iam::{account}:user/{self.server.sts_user}</Arn><UserId>AIDAFAKEUSERID</UserId>"  # type: ignore[attr-defined]
            f"<Account>{account}</Account></GetCallerIdentityResult>"
            "<ResponseMetadata><RequestId>fake</RequestId></ResponseMetadata></GetCallerIdentityResponse>"
        ).encode()
        self._send(200, body, {"Content-Type": "text/xml"})

    def _split(self) -> tuple[str, str, dict]:
        parsed = urllib.parse.urlsplit(self.path)
        parts = parsed.path.lstrip("/").split("/", 1)
        bucket = parts[0]
        key = urllib.parse.unquote(parts[1]) if len(parts) > 1 else ""
        query = dict(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))
        return bucket, key, query

    def _send(self, code: int, body: bytes = b"", headers: dict | None = None) -> None:
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD" and body:
            self.wfile.write(body)
            if getattr(self, "_rec", None) is not None:
                self._rec["bytes"] = len(body)

    def _not_found(self, key: str) -> None:
        body = (
            '<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code>'
            f"<Message>The specified key does not exist.</Message><Key>{escape(key)}</Key></Error>"
        ).encode()
        self._send(404, body, {"Content-Type": "application/xml"})

    def _object_headers(self, path: Path) -> dict:
        st = path.stat()
        etag = hashlib.md5(path.read_bytes()).hexdigest()  # noqa: S324 - S3 etag semantics
        return {
            "Content-Type": "application/octet-stream",
            "ETag": f'"{etag}"',
            "Last-Modified": email.utils.formatdate(st.st_mtime, usegmt=True),
            "Accept-Ranges": "bytes",
            "x-amz-request-id": "fake",
        }

    # ── verbs ────────────────────────────────────────────────────────────────────────────
    def do_HEAD(self) -> None:  # noqa: N802
        self._record()
        if self._gate():
            return
        bucket, key, _q = self._split()
        if bucket != self.bucket:
            self._send(404, b"", {"Content-Type": "application/xml"})
            return
        if not key:
            self._send(200)
            return
        path = self.root / key
        if path.is_file():
            h = self._object_headers(path)
            self.send_response(200)
            for k, v in h.items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(path.stat().st_size))
            self.end_headers()
            return
        self._not_found(key)

    def do_GET(self) -> None:  # noqa: N802
        self._record()
        if self._gate():
            return
        bucket, key, q = self._split()
        if bucket != self.bucket:
            self._send(404, b"<Error><Code>NoSuchBucket</Code></Error>", {"Content-Type": "application/xml"})
            return
        if not key or "list-type" in q or "prefix" in q or "delimiter" in q:
            self._list(q)
            return
        path = self.root / key
        if not path.is_file():
            self._not_found(key)
            return
        data = path.read_bytes()
        headers = self._object_headers(path)
        rng = self.headers.get("Range")
        if rng and rng.startswith("bytes="):
            spec = rng[len("bytes="):]
            start_s, _, end_s = spec.partition("-")
            start = int(start_s) if start_s else 0
            end = int(end_s) if end_s else len(data) - 1
            end = min(end, len(data) - 1)
            chunk = data[start : end + 1]
            headers["Content-Range"] = f"bytes {start}-{end}/{len(data)}"
            self._send(206, chunk, headers)
            return
        self._send(200, data, headers)

    def _list(self, q: dict) -> None:
        prefix = q.get("prefix", "")
        delimiter = q.get("delimiter", "")
        max_keys = int(q.get("max-keys", "1000"))
        token = q.get("continuation-token", "")
        keys: list[tuple[str, Path]] = []
        for p in sorted(self.root.rglob("*")):
            if p.is_file():
                k = p.relative_to(self.root).as_posix()
                if k.startswith(prefix):
                    keys.append((k, p))
        contents: list[tuple[str, Path]] = []
        prefixes: set[str] = set()
        for k, p in keys:
            if delimiter:
                rest = k[len(prefix):]
                if delimiter in rest:
                    prefixes.add(prefix + rest.split(delimiter, 1)[0] + delimiter)
                    continue
            contents.append((k, p))
        start = int(token) if token else 0
        page = contents[start : start + max_keys]
        truncated = start + max_keys < len(contents)
        xml = ['<?xml version="1.0" encoding="UTF-8"?>',
               '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
               f"<Name>{escape(self.bucket)}</Name><Prefix>{escape(prefix)}</Prefix>",
               f"<KeyCount>{len(page) + len(prefixes)}</KeyCount><MaxKeys>{max_keys}</MaxKeys>",
               f"<IsTruncated>{'true' if truncated else 'false'}</IsTruncated>"]
        if delimiter:
            xml.append(f"<Delimiter>{escape(delimiter)}</Delimiter>")
        if truncated:
            xml.append(f"<NextContinuationToken>{start + max_keys}</NextContinuationToken>")
        for k, p in page:
            st = p.stat()
            lm = email.utils.formatdate(st.st_mtime, usegmt=True)
            # ISO-8601 for the XML body (S3 format)
            import datetime as _dt
            iso = _dt.datetime.fromtimestamp(st.st_mtime, tz=_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
            etag = hashlib.md5(p.read_bytes()).hexdigest()  # noqa: S324
            xml.append(
                f"<Contents><Key>{escape(k)}</Key><LastModified>{iso}</LastModified>"
                f'<ETag>"{etag}"</ETag><Size>{st.st_size}</Size><StorageClass>STANDARD</StorageClass></Contents>'
            )
            del lm
        for cp in sorted(prefixes):
            xml.append(f"<CommonPrefixes><Prefix>{escape(cp)}</Prefix></CommonPrefixes>")
        xml.append("</ListBucketResult>")
        self._send(200, "".join(xml).encode(), {"Content-Type": "application/xml"})


class FakeS3Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, root: Path, bucket: str, port: int = 0):
        super().__init__(("127.0.0.1", port), FakeS3Handler)
        self.root = Path(root)
        self.bucket = bucket
        self.requests: list[dict] = []
        self.requester_pays_seen = 0
        # The opt-in error shapes (see the module docstring); all off by default
        self.keys: dict[str, str] = {}
        self.strict_keys = False
        self.bucket_region: str | None = None
        self.requester_pays_required = False
        self.sts_account = "123456784821"
        self.sts_user = "fake-user"

    @property
    def endpoint_url(self) -> str:
        return f"http://127.0.0.1:{self.server_address[1]}"


def start_in_thread(root: Path, bucket: str, port: int = 0) -> FakeS3Server:
    server = FakeS3Server(root, bucket, port)
    thread = threading.Thread(target=server.serve_forever, daemon=True, name="fake-s3")
    thread.start()
    return server


def storage_options_for(server: FakeS3Server) -> dict:
    """The fsspec/s3fs storage options that point a client at this server (dummy credentials)."""
    return {
        "key": "fake-key-id",
        "secret": "fake-secret",
        "client_kwargs": {"endpoint_url": server.endpoint_url, "region_name": "us-east-1"},
        "config_kwargs": {"s3": {"addressing_style": "path"}},
    }


if __name__ == "__main__":
    root_arg = Path(sys.argv[1])
    port_arg = int(sys.argv[2]) if len(sys.argv) > 2 else 9911
    bucket_arg = sys.argv[3] if len(sys.argv) > 3 else "fake-gnw"
    srv = FakeS3Server(root_arg, bucket_arg, port_arg)
    # Error shapes for a stand-in: FAKES3_KEYS="id=ok,other=invalid", FAKES3_STRICT_KEYS=1,
    # FAKES3_BUCKET_REGION=us-east-1, FAKES3_REQUESTER_PAYS_REQUIRED=1
    for pair in filter(None, os.environ.get("FAKES3_KEYS", "").split(",")):
        k, _, v = pair.partition("=")
        srv.keys[k] = v or "ok"
    srv.strict_keys = os.environ.get("FAKES3_STRICT_KEYS") == "1"
    srv.bucket_region = os.environ.get("FAKES3_BUCKET_REGION") or None
    srv.requester_pays_required = os.environ.get("FAKES3_REQUESTER_PAYS_REQUIRED") == "1"
    print(f"fake-s3 serving {root_arg} as s3://{bucket_arg} at {srv.endpoint_url}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
