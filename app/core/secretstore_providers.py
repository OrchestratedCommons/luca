# SPDX-License-Identifier: Apache-2.0

"""Credential provider registry: the providers the secret store knows and how each is treated.

secretstore.py re-exports these names.
"""

from __future__ import annotations

from typing import Literal

# `kind` is declared per entry and is the single driver of whether the field's value
# is ever returned or rendered: identifier fields are visible, authenticator fields
# are never returned (no `value` on the authenticator descriptor, see schemas.py).
# CredentialSource / CredentialReason are defined once in app.credential_vocab (a leaf
# module with no imports beyond typing, outside app.core) and imported here and by
# app.api.schemas, so importing the API schema layer never pulls app.core into a
# router's import closure.
CredentialKind = Literal["identifier", "authenticator"]

PROVIDER_FIELDS: dict[str, dict[str, object]] = {
    "planet": {
        "kind": "authenticator",
        "needs_username": True,
        "env_var": "PLANET_API_KEY",
        "category": "basemap",
    },
    "google": {
        "kind": "authenticator",
        "needs_username": False,
        "env_var": "GOOGLE_MAPS_API_KEY",
        "category": "basemap",
    },
    "cdse": {
        "kind": "identifier",
        "needs_username": False,
        "env_var": "CDSE_INSTANCE_ID",
        "category": "basemap",
    },
    # The keyed XYZ "satellite" basemap. Its key resolves through this one chain (env
    # SATELLITE_TILES_API_KEY > Docker secret > credential manager > store); the plaintext
    # config key maps.satellite_tiles_api_key is deprecated and ignored.
    # Not a Settings card (its category is not "basemap": no card, no Test connection) and
    # not in the credential list.
    "satellite": {
        "kind": "authenticator",
        "needs_username": False,
        "env_var": "SATELLITE_TILES_API_KEY",
        "category": "basemap_template",
        "settings_listed": False,
    },
    # The keyed XYZ "light" basemap (CARTO Positron class): same chain and shape as "satellite"; the deployer's
    # own key only, no yaml key field exists.
    "light": {
        "kind": "authenticator",
        "needs_username": False,
        "env_var": "LIGHT_TILES_API_KEY",
        "category": "basemap_template",
        "settings_listed": False,
    },
    # One shared AWS credential for every S3 dataset source. `pair_names` are the AWS
    # standard names, read as env variables, Docker secret files and (by default)
    # credential-manager targets; the legacy single variable LUC_ANALYTICS_SOURCE_S3_KEY
    # ("<key id>:<secret>") is still read after them. A pair credential (`pair_required`)
    # wins a tier only with both halves; a half pair falls through.
    "dataset_source_s3": {
        "kind": "authenticator",
        "needs_username": True,
        "pair_required": True,
        "pair_names": ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"),
        "env_var": "LUC_ANALYTICS_SOURCE_S3_KEY",
        "category": "dataset_source",
    },
    "dataset_source_https": {
        "kind": "authenticator",
        "needs_username": True,
        "pair_required": True,
        "env_var": "LUC_ANALYTICS_SOURCE_HTTPS_AUTH",
        "category": "dataset_source",
        # HTTPS sources are refused: the Settings credential list does not offer this entry
        "settings_listed": False,
    },
}


def _check_provider_registry(registry: dict[str, dict[str, object]]) -> None:
    """Refuse a registry entry whose `kind` is missing or outside CredentialKind.

    Absence is refused and never defaulted: every entry must declare its kind so a
    future provider cannot silently inherit a wrong treatment. The message names the
    provider, never a value.
    """
    for provider, meta in registry.items():
        kind = meta.get("kind")
        if kind not in CredentialKind.__args__:
            raise RuntimeError(
                f"provider registry entry {provider!r} is missing a valid credential kind"
            )

_check_provider_registry(PROVIDER_FIELDS)


def _provider_meta(provider: str) -> dict[str, object]:
    meta = PROVIDER_FIELDS.get(provider)
    if meta is None:
        raise KeyError(provider)
    return meta
