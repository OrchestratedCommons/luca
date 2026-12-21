# SPDX-License-Identifier: Apache-2.0
"""Test that the credentials API reports a corrupt master key file as an invalid key, not an error."""
from __future__ import annotations

from app.core import masterkey_os, secretstore
from tests.core.test_credential_chain import n1_client  # noqa: F401
from tests.core.test_masterkey_os_safety import TargetStore


def test_corrupt_key_file_lists_credentials_with_invalid_status(n1_client):  # noqa: F811
    client, cfg = n1_client
    masterkey_os.set_backend(TargetStore())
    secretstore._generated_key_path(cfg).parent.mkdir(parents=True, exist_ok=True)
    secretstore._generated_key_path(cfg).write_bytes(b"garbage")
    r = client.get("/api/settings/credentials")
    assert r.status_code == 200
    mk = r.json()["master_key"]
    assert mk["origin"] == "invalid" and mk["path"] == str(secretstore._generated_key_path(cfg))
    assert "garbage" not in r.text
