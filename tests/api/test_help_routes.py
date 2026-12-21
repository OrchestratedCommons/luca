# SPDX-License-Identifier: Apache-2.0
"""The "?" menu routes: GET /api/help, /api/help/guide/{page}, /api/help/legal/{name}, and the help: config block."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import config_help
from app.api import deps
from app.api.main import create_app
from app.api.routers import help as help_routes
from app.config import AppConfig, DatasetConfig
from app.config_help import HelpConfig, builtin_downloads, builtin_install_scripts, resolved_downloads
from app.version import BUILD_COMMIT_ENV, __version__, build_commit


def _client(help_block: dict | None = None) -> TestClient:
    cfg = AppConfig(datasets=DatasetConfig(uris={}), help=HelpConfig(**(help_block or {})))
    app = create_app()
    app.dependency_overrides[deps.get_config] = lambda: cfg
    return TestClient(app)


SHIPPED = {
    "amd64": {"url": "https://luca.orchestratedcommons.org/luca/amd64/luc-analytics-latest-amd64.tar.gz",
              "checksum_url": "https://luca.orchestratedcommons.org/luca/amd64/luc-analytics-latest-amd64.tar.gz.sha256"},
    "arm64": {"url": "https://luca.orchestratedcommons.org/luca/arm64/luc-analytics-latest-arm64.tar.gz",
              "checksum_url": "https://luca.orchestratedcommons.org/luca/arm64/luc-analytics-latest-arm64.tar.gz.sha256"},
}


def test_help_info_defaults_serve_the_shipped_download_folders():
    # The shipped links are download folders (image + .sha256 inside), so there is no separate checksum link.
    body = _client().get("/api/help").json()
    assert body["app_name"] == "LUC Analytics"
    assert body["version"] == __version__
    assert body["license"] == "Apache-2.0"
    assert body["contact_email"] == "info@orchestratedcommons.org"
    assert body["beta"] is True
    assert body["legal"] == ["LICENSE", "NOTICE", "DATA-ATTRIBUTION", "THIRD-PARTY-NOTICES"]
    assert body["downloads"] == SHIPPED


def test_no_link_anywhere_is_null(monkeypatch):
    # Neither the config file nor the built-in table has a link: the menu shows its "not configured" note.
    monkeypatch.setattr(config_help, "BUILTIN_DOWNLOADS", {"amd64": {}, "arm64": {"url": ""}})
    assert _client().get("/api/help").json()["downloads"] == {
        "amd64": {"url": None, "checksum_url": None},
        "arm64": {"url": None, "checksum_url": None},
    }


def test_configured_download_links_are_served():
    body = _client({"downloads": {"arm64": {"url": "https://example.org/arm", "checksum_url": "https://example.org/arm.sha256"}}}).get("/api/help").json()
    assert body["downloads"]["arm64"] == {"url": "https://example.org/arm", "checksum_url": "https://example.org/arm.sha256"}
    assert body["downloads"]["amd64"] == SHIPPED["amd64"]


def test_builtin_default_fills_an_empty_or_absent_config_value(monkeypatch):
    # An upgraded install's config file has no help: block (or an empty url): the built-in default applies.
    monkeypatch.setitem(config_help.BUILTIN_DOWNLOADS, "amd64", {"url": "https://example.org/x64", "checksum_url": ""})
    assert resolved_downloads(HelpConfig())["amd64"] == {"url": "https://example.org/x64", "checksum_url": None}
    explicit_empty = HelpConfig(downloads={"amd64": {"url": ""}})
    assert resolved_downloads(explicit_empty)["amd64"]["url"] == "https://example.org/x64"
    # ...and a configured value wins over it.
    configured = HelpConfig(downloads={"amd64": {"url": "https://example.org/mine"}})
    assert resolved_downloads(configured)["amd64"]["url"] == "https://example.org/mine"


@pytest.mark.parametrize("bad", ["ftp://example.org/x", "javascript:alert(1)", "example.org/no-scheme", "https://"])
def test_download_url_must_be_http(bad):
    with pytest.raises(ValidationError):
        HelpConfig(downloads={"amd64": {"url": bad}})


def test_misspelt_help_key_is_refused():
    with pytest.raises(ValidationError):
        HelpConfig(downloads={"amd64": {"uri": "https://example.org"}})
    with pytest.raises(ValidationError):
        HelpConfig(downloads={"x86": {"url": "https://example.org"}})


def test_build_commit_from_environment(monkeypatch):
    monkeypatch.delenv(BUILD_COMMIT_ENV, raising=False)
    assert build_commit() == "unknown"
    monkeypatch.setenv(BUILD_COMMIT_ENV, "105ef19")
    assert build_commit() == "105ef19"
    monkeypatch.setenv(BUILD_COMMIT_ENV, "bad value; rm")
    assert build_commit() == "unknown"
    assert _client().get("/api/help").json()["build_commit"] == "unknown"


def test_guide_pages_list_readme_then_chapters():
    pages = help_routes.guide_pages()
    assert pages[0] == "README"
    assert pages[1:] == sorted(pages[1:])
    assert "01-install-and-start" in pages and "07-troubleshooting" in pages
    assert "STYLE" not in pages


@pytest.mark.parametrize("lang", ["es", "fr", "id", "pt"])
def test_guide_page_in_the_ui_language(lang):
    body = _client().get(f"/api/help/guide/01-install-and-start?lang={lang}").json()
    assert body["lang"] == lang and body["fallback"] is False
    english = _client().get("/api/help/guide/01-install-and-start?lang=en").json()
    assert body["markdown"] != english["markdown"]
    assert [p["page"] for p in body["pages"]] == help_routes.guide_pages()


TRANSLATION_NOTES = {
    "es": "> Esta guía se tradujo automáticamente del inglés y puede contener errores.",
    "fr": "> Ce guide a été traduit automatiquement de l’anglais et peut contenir des erreurs.",
    "id": "> Panduan ini diterjemahkan oleh mesin dari bahasa Inggris dan mungkin mengandung kesalahan.",
    "pt": "> Este guia foi traduzido automaticamente do inglês e pode conter erros.",
}


@pytest.mark.parametrize("lang", ["es", "fr", "id", "pt"])
def test_served_guide_readme_states_machine_translation(lang):
    body = _client().get(f"/api/help/guide/README?lang={lang}").json()
    assert body["lang"] == lang
    assert TRANSLATION_NOTES[lang] in body["markdown"]


def test_english_served_guide_readme_has_no_machine_translation_note():
    body = _client().get("/api/help/guide/README?lang=en").json()
    for note in TRANSLATION_NOTES.values():
        assert note not in body["markdown"]


def test_guide_page_falls_back_to_english(tmp_path, monkeypatch):
    (tmp_path / "es").mkdir()
    (tmp_path / "README.md").write_text("# Guide\n", encoding="utf-8")
    (tmp_path / "01-start.md").write_text("# Start\n", encoding="utf-8")
    (tmp_path / "es" / "README.md").write_text("# Guía\n", encoding="utf-8")
    monkeypatch.setattr(help_routes, "GUIDE_DIR", tmp_path)
    body = _client().get("/api/help/guide/01-start?lang=es").json()
    assert body == {
        "page": "01-start", "lang": "en", "fallback": True, "markdown": "# Start\n",
        "pages": [{"page": "README", "title": "Guía"}, {"page": "01-start", "title": "Start"}],
    }


@pytest.mark.parametrize("page", ["STYLE", "../NOTICE", "..%2FNOTICE", "01-install-and-start.md", "nope"])
def test_unknown_guide_page_is_404(page):
    assert _client().get(f"/api/help/guide/{page}").status_code == 404


def test_legal_files():
    client = _client()
    notice = client.get("/api/help/legal/NOTICE").json()
    assert notice["format"] == "text" and "LUC Analytics" in notice["content"]
    third = client.get("/api/help/legal/THIRD-PARTY-NOTICES").json()
    assert third["format"] == "markdown" and "marked" in third["content"]
    assert client.get("/api/help/legal/pyproject.toml").status_code == 404
    assert client.get("/api/help/legal/..%2FLICENSE").status_code == 404


def test_shipped_builtin_downloads_pass_the_config_model():
    # The table ships in every image: it must load through the same model as a config file.
    builtin_downloads()


@pytest.mark.parametrize("table", [
    {"amd64": {"url": "ftp://example.org/x", "checksum_url": ""}, "arm64": {"url": "", "checksum_url": ""}},
    {"amd64": {"ulr": "https://example.org/x"}, "arm64": {}},
    {"amd64": {}, "arm64": {}, "x86": {}},
])
def test_bad_builtin_downloads_table_is_refused(monkeypatch, table):
    monkeypatch.setattr(config_help, "BUILTIN_DOWNLOADS", table)
    with pytest.raises(ValueError):
        builtin_downloads()


@pytest.mark.parametrize("bad", ["", "elliott", "a@b", "a b@c.org"])
def test_contact_email_must_look_like_an_address(bad):
    with pytest.raises(ValueError):
        HelpConfig(contact_email=bad)


def test_install_scripts_default_to_the_site_root_links():
    # The app ships the live direct links (served from the site root, bytes checked against the release sha256).
    assert _client().get("/api/help").json()["install_scripts"] == {
        "windows": "https://luca.orchestratedcommons.org/install-luca.ps1",
        "mac_linux": "https://luca.orchestratedcommons.org/install-luca.sh",
    }


def test_install_scripts_are_null_when_no_link_is_built_in_or_configured(monkeypatch):
    monkeypatch.setattr(config_help, "BUILTIN_INSTALL_SCRIPTS", {"windows": "", "mac_linux": ""})
    assert _client().get("/api/help").json()["install_scripts"] == {"windows": None, "mac_linux": None}


def test_configured_install_script_links_are_served():
    body = _client({"install_scripts": {"windows": "https://example.org/install-luca.ps1"}}).get("/api/help").json()
    assert body["install_scripts"] == {"windows": "https://example.org/install-luca.ps1", "mac_linux": "https://luca.orchestratedcommons.org/install-luca.sh"}


def test_builtin_install_script_default_fills_an_empty_config_value(monkeypatch):
    monkeypatch.setitem(config_help.BUILTIN_INSTALL_SCRIPTS, "mac_linux", "https://example.org/install-luca.sh")
    body = _client({"install_scripts": {"mac_linux": ""}}).get("/api/help").json()
    assert body["install_scripts"]["mac_linux"] == "https://example.org/install-luca.sh"


@pytest.mark.parametrize("block", [{"windows": "file:///C:/x.ps1"}, {"linux": "https://example.org/x.sh"}])
def test_bad_install_script_config_is_refused(block):
    with pytest.raises(ValidationError):
        HelpConfig(install_scripts=block)


def test_shipped_builtin_install_scripts_pass_the_config_model(monkeypatch):
    builtin_install_scripts()
    monkeypatch.setattr(config_help, "BUILTIN_INSTALL_SCRIPTS", {"windows": "ftp://example.org/x", "mac_linux": ""})
    with pytest.raises(ValueError):
        builtin_install_scripts()
