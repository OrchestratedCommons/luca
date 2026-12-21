# SPDX-License-Identifier: Apache-2.0

"""Help menu settings: the `help:` block of the config.

The Downloads entry of the app's "?" menu links to the latest image files. Each link resolves in this order:
the value in the config file when it is not empty, else the built-in default in `BUILTIN_DOWNLOADS` below (the
ONE place the app ships download links, so an upgraded install whose config file predates the `help:` block
still gets them), else nothing, and the menu shows a "not configured" note. The links are meant to be
redirectable URLs that the publisher points at each new edition.
"""
from __future__ import annotations

from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, model_validator

# The image builds the menu offers. amd64 serves Windows/Linux on Intel or AMD and Intel Macs; arm64 serves Windows
# on ARM and Apple Silicon Macs (Docker Desktop runs the linux/<arch> image natively on each).
ARCHES = ("amd64", "arm64")

# Built-in download links, per build: {"url": ..., "checksum_url": ...}; checksum_url is optional (absent or empty =
# no check-file row). Each url is a direct link to the newest image file of that build and checksum_url the link to
# its .sha256 file; both are served by the Cloudflare Worker of the download host.
BUILTIN_DOWNLOADS: dict[str, dict[str, str]] = {
    "amd64": {"url": "https://luca.orchestratedcommons.org/luca/amd64/luc-analytics-latest-amd64.tar.gz",
              "checksum_url": "https://luca.orchestratedcommons.org/luca/amd64/luc-analytics-latest-amd64.tar.gz.sha256"},
    "arm64": {"url": "https://luca.orchestratedcommons.org/luca/arm64/luc-analytics-latest-arm64.tar.gz",
              "checksum_url": "https://luca.orchestratedcommons.org/luca/arm64/luc-analytics-latest-arm64.tar.gz.sha256"},
}

# Built-in direct links to the one-command install and upgrade scripts (scripts/install-luca.ps1 for Windows,
# scripts/install-luca.sh for macOS and Linux), served from the site root as text/plain. Empty = no direct link: the
# menu then says that the scripts are in the download folders. Same order as the downloads: the config value, else
# this default, else nothing.
SCRIPT_PLATFORMS = ("windows", "mac_linux")
BUILTIN_INSTALL_SCRIPTS: dict[str, str] = {
    "windows": "https://luca.orchestratedcommons.org/install-luca.ps1",
    "mac_linux": "https://luca.orchestratedcommons.org/install-luca.sh",
}

CONTACT_EMAIL_DEFAULT = "info@orchestratedcommons.org"


def _check_url(value: str, where: str) -> str:
    value = (value or "").strip()
    if not value:
        return ""
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ValueError(f"{where} must be an http(s) URL or empty, got {value!r}")
    return value


class HelpDownload(BaseModel):
    # An unknown key is refused: a misspelt link key must fail at load, not leave the menu silently empty.
    model_config = ConfigDict(extra="forbid")
    url: str = ""
    checksum_url: str = ""

    @model_validator(mode="after")
    def _validate(self) -> "HelpDownload":
        self.url = _check_url(self.url, "help.downloads.<build>.url")
        self.checksum_url = _check_url(self.checksum_url, "help.downloads.<build>.checksum_url")
        return self


class HelpDownloads(BaseModel):
    model_config = ConfigDict(extra="forbid")
    amd64: HelpDownload = Field(default_factory=HelpDownload)
    arm64: HelpDownload = Field(default_factory=HelpDownload)


class HelpInstallScripts(BaseModel):
    model_config = ConfigDict(extra="forbid")
    windows: str = ""
    mac_linux: str = ""

    @model_validator(mode="after")
    def _validate(self) -> "HelpInstallScripts":
        for platform in SCRIPT_PLATFORMS:
            setattr(self, platform, _check_url(getattr(self, platform), f"help.install_scripts.{platform}"))
        return self


class HelpConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    contact_email: str = CONTACT_EMAIL_DEFAULT
    downloads: HelpDownloads = Field(default_factory=HelpDownloads)
    install_scripts: HelpInstallScripts = Field(default_factory=HelpInstallScripts)

    @model_validator(mode="after")
    def _validate(self) -> "HelpConfig":
        email = self.contact_email.strip()
        local, _, domain = email.partition("@")
        if not local or "." not in domain or any(c.isspace() for c in email):
            raise ValueError(f"help.contact_email must be an e-mail address, got {self.contact_email!r}")
        self.contact_email = email
        return self


def builtin_downloads() -> HelpDownloads:
    """`BUILTIN_DOWNLOADS` through the same model as the config file: a typo (bad URL, misspelt key) raises here."""
    return HelpDownloads.model_validate(BUILTIN_DOWNLOADS)


def builtin_install_scripts() -> HelpInstallScripts:
    """`BUILTIN_INSTALL_SCRIPTS` through the config model: a bad URL or a misspelt key raises here."""
    return HelpInstallScripts.model_validate(BUILTIN_INSTALL_SCRIPTS)


# Checked when the module loads, so a bad built-in table stops the app at start (and the tests), not every /api/help.
builtin_downloads()
builtin_install_scripts()


def resolved_install_scripts(cfg: HelpConfig) -> dict[str, str | None]:
    """Per platform, the effective script link: the config value when set, else the built-in default, else None."""
    builtin = builtin_install_scripts()
    return {p: (getattr(cfg.install_scripts, p) or getattr(builtin, p) or None) for p in SCRIPT_PLATFORMS}


def resolved_downloads(cfg: HelpConfig) -> dict[str, dict[str, str | None]]:
    """Per build, the effective {url, checksum_url}: the config value when set, else the built-in default, else None."""
    builtin = builtin_downloads()
    out: dict[str, dict[str, str | None]] = {}
    for arch in ARCHES:
        configured: HelpDownload = getattr(cfg.downloads, arch)
        default: HelpDownload = getattr(builtin, arch)
        out[arch] = {key: (getattr(configured, key) or getattr(default, key) or None) for key in ("url", "checksum_url")}
    return out
