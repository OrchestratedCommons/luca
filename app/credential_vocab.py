# SPDX-License-Identifier: Apache-2.0

"""app.credential_vocab — the credential vocabulary, kept outside app.core.

``CredentialSource`` and ``CredentialReason`` are pure type aliases (``Literal`` unions)
with no runtime dependency. They are imported by BOTH ``app.core.secretstore`` (the store
that produces them) and ``app.api.schemas`` (the wire schema that carries them). They live
in a leaf module that is NOT under ``app.core.*`` and imports nothing beyond ``typing`` so
that importing the API schema layer — and any router that pulls it, e.g.
``app.api.routers.lists`` — never drags ``app.core.*`` into its import closure.

The import-graph test (``tests/api/test_overlays.py``) requires this: ``lists.py`` may reach
``app.core.*`` only through the ``app.ingest`` seam, and an API-schema dependency on
``app.core.secretstore`` would put the whole of ``app.core`` (including
``app.core.credmanager``) into every ``schemas`` importer's closure. These aliases have no
runtime value, so their home is a vocabulary leaf with no imports of its own.

``CredentialKind`` is deliberately NOT here: it is the field-kind driver of the registry
(identifier | authenticator) and is consumed only inside ``app.core.secretstore``, so it
stays beside the registry that declares it.
"""
from typing import Literal

# A masked identifier turns a diagnosable misconfiguration into an opaque one.
CredentialSource = Literal["none", "env", "docker_secret", "credential_manager", "store"]
CredentialReason = Literal["key_unreadable"]
