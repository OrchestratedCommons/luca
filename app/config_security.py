# SPDX-License-Identifier: Apache-2.0

"""Security settings: the `security:` block of the config.

Where master keys and secrets are stored and how credentials are resolved from the OS credential manager.
Secret values never appear in config.
"""
from __future__ import annotations
import math
from pydantic import BaseModel, ConfigDict, Field, model_validator


class SecurityConfig(BaseModel):
    # An unknown key is refused (not ignored): a misspelt security setting must fail at load, not fall back to a default.
    model_config = ConfigDict(extra="forbid")
    # Legacy master-key file: read when it exists (older installs), never created any more.
    secret_key_file: str = "./secret.key"
    secret_store_dir: str = "./data/secrets.d"
    # Where the app may GENERATE a master key when none is supplied (env LUC_ANALYTICS_SECRET_KEY or a Docker
    # secret). None -> env LUC_ANALYTICS_STATE_DIR -> the per-user state dir (see secretstore._state_dir). A
    # generated key is never written inside the application tree.
    state_dir: str | None = None
    # Docker secret files (/run/secrets/<NAME>, NAME = the credential's environment variable name). None -> /run/secrets.
    docker_secrets_dir: str | None = None
    credential_manager_names: dict[str, list[str]] = Field(default_factory=dict)
    # Two-part credentials read from the OS credential manager as two targets (one for the id, one for the secret).
    # Default: the shared AWS credential for every S3 dataset source, under the AWS standard names.
    credential_manager_pairs: dict[str, dict[str, list[str]]] = Field(
        default_factory=lambda: {
            "dataset_source_s3": {"id": ["AWS_ACCESS_KEY_ID"], "secret": ["AWS_SECRET_ACCESS_KEY"]},
        }
    )
    powershell_path: str | None = None
    cred_resolver_timeout_s: float = 5.0
    # The process starts COLD: the very first credential-manager read after a start pays the cold
    # WSL->Windows interop + PowerShell start, which can exceed cred_resolver_timeout_s (5.0 s). While COLD
    # every credential-manager read uses this longer deadline; the first read that ends hit or not_found makes
    # the process WARM and every later read uses cred_resolver_timeout_s. The latch is one-way: a timed_out or
    # failed read while COLD leaves it COLD, and once WARM a later timed_out/failed read does not return it to COLD.
    cred_resolver_cold_timeout_s: float = 30.0
    # When true the app lifespan starts a background warm-up that resolves every configured
    # credential-manager provider through the ONE chain, so the first job after a start finds a warm cache.
    # Startup never waits on it and never fails because of it. false = no warm-up (the first job pays the cold read).
    cred_resolver_warmup: bool = True
    # How long a credential-manager NOT-FOUND is reused in process memory; 0 = never.
    # This governs only a not-found; a HIT uses cred_resolver_success_cache_s and a resolver
    # FAILURE is never cached at all.
    cred_resolver_cache_s: float = 30.0
    # How long a credential-manager HIT is reused in process memory; 0 = off. 6 h default so a key the
    # app already read from Windows Credential Manager keeps working through a flaky WSL->Windows interop window.
    cred_resolver_success_cache_s: float = 21600.0
    # Every probe leg carries an explicit, configurable deadline. A hang must give up and be
    # classified, never block the caller indefinitely. Read when the config loads (the config is cached), so a
    # config.yaml edit applies after a restart.
    probe_timeout_s: float = 30.0
    # The AWS STS endpoint "Check credentials" calls (None = AWS's own for datasets.upstream.region)
    sts_endpoint_url: str | None = None
    # The deployer's lock: which credential SOURCE each credential must use. A provider name (or "*") mapped
    # to a source id, or to "auto" to force the Automatic order (which stops a user pinning it). It overrides
    # any user pin, the app never writes it, and it takes effect at the next start. Empty = no lock (the
    # shipped default, in the Docker image too). An unknown provider or source id is refused at load.
    credential_source_lock: dict[str, str] = Field(default_factory=dict)
    # The USER's per-credential source pin, written by Settings to the runtime overlay (the app-managed copy);
    # a value here is the base a pin falls back to when the overlay carries none. Absent = Automatic. A pin
    # naming a source this build no longer registers blocks only its own credential.
    credential_source_pins: dict[str, str] = Field(default_factory=dict)
    # Per-credential lookup NAMES a named source reads (Credential Manager today), by provider and source id:
    #   {dataset_source_s3: {credential_manager: {id: [...], secret: [...], single: [...]}}}
    # The values above (credential_manager_pairs / credential_manager_names) are the DEFAULTS; a value here is
    # the user's override from the runtime overlay, validated by the source's own plug-in. Changing a name
    # never writes to the external store: it only changes which entry the app reads.
    credential_names: dict[str, dict[str, dict[str, list[str]]]] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _check_timeouts_positive(self) -> "SecurityConfig":
        if self.cred_resolver_timeout_s <= 0:
            raise ValueError(
                "security.cred_resolver_timeout_s must be > 0, "
                f"got {self.cred_resolver_timeout_s}"
            )
        if not math.isfinite(self.cred_resolver_cold_timeout_s) or self.cred_resolver_cold_timeout_s <= 0:
            raise ValueError(
                "security.cred_resolver_cold_timeout_s must be a finite number > 0, "
                f"got {self.cred_resolver_cold_timeout_s}"
            )
        if not math.isfinite(self.cred_resolver_cache_s) or self.cred_resolver_cache_s < 0:
            raise ValueError(
                "security.cred_resolver_cache_s must be a finite number >= 0, "
                f"got {self.cred_resolver_cache_s}"
            )
        if not math.isfinite(self.cred_resolver_success_cache_s) or self.cred_resolver_success_cache_s < 0:
            raise ValueError(
                "security.cred_resolver_success_cache_s must be a finite number >= 0, "
                f"got {self.cred_resolver_success_cache_s}"
            )
        if self.probe_timeout_s <= 0:
            raise ValueError(
                "security.probe_timeout_s must be > 0, "
                f"got {self.probe_timeout_s}"
            )
        return self

    @model_validator(mode="after")
    def _check_credential_source_lock(self) -> "SecurityConfig":
        """A lock naming an unknown credential or an unregistered source fails AT LOAD.

        The lock is deployer config read once at start, so a typo must be loud (the whole file is
        extra="forbid" for the same reason); the runtime overlay's pin is deliberately NOT validated this
        way, because rejecting the overlay would also drop the memory settings it carries.
        """
        if not self.credential_source_lock:
            return self
        from app.core.credsources import SOURCES  # local: keeps app.config's import closure free of app.core
        from app.core.secretstore_providers import PROVIDER_FIELDS

        for provider, source in self.credential_source_lock.items():
            if provider != "*" and provider not in PROVIDER_FIELDS:
                raise ValueError(
                    "security.credential_source_lock names an unregistered credential "
                    f"{provider!r} (use a provider name or \"*\")"
                )
            if source != "auto" and source not in SOURCES:
                raise ValueError(
                    "security.credential_source_lock for "
                    f"{provider!r} names an unregistered credential source {source!r} "
                    "(use a source id or \"auto\")"
                )
        return self
