# SPDX-License-Identifier: Apache-2.0
"""The server's user-facing text in the UI languages (app/i18n.py, app/locales/<lang>.json).

Covers the negotiator (?lang= > luc_lang cookie > Accept-Language > en), the access-key pages and JSON
refusals, the attribution payload and the CSV attribution block, the data-used sidecar, the localized
list/location error details, and the catalog's key and placeholder parity. English stays byte-identical
to the text served before the catalog existed. (Which non-English values may equal English is checked by
web/scripts/check-i18n.mjs against web/scripts/i18n-allowlist.json, the one allowlist.)
"""
from __future__ import annotations

import csv
import json
import re
import string
from datetime import date

import pytest
from fastapi.testclient import TestClient

from app import i18n
from app.api import access
from app.api.main import create_app
from app.results import attribution

DAY = date(2026, 10, 1)


# ── negotiator ──────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("explicit,cookie,accept,expected", [
    ("fr", "es", "id", "fr"),                    # explicit wins
    (None, "es", "id", "es"),                    # then the cookie
    (None, None, "id", "id"),                    # then Accept-Language
    (None, None, None, "en"),                    # else English
    ("xx", "zz", "de, pt-BR;q=0.5", "pt"),       # unknown values fall through, never an error
    ("", None, "es-419,en;q=0.8", "es"),         # region tags reduce to the language
    (None, None, "pt-BR", "pt"),
    (None, None, "en;q=0.3, fr;q=0.9, es;q=0.5", "fr"),  # highest q wins
    (None, None, "fr;q=0, es", "es"),            # q=0 means "not acceptable"
    (None, None, "de, ja", "en"),                # nothing supported
    (None, None, "id;q=0.7, es;q=0.7", "id"),    # a tie keeps header order
    ("PT_br", None, None, "pt"),
    (None, None, "*", "en"),
])
def test_resolve_language_order(explicit, cookie, accept, expected):
    assert i18n.resolve_language(explicit, cookie, accept) == expected


def test_t_falls_back_to_english_and_formats(monkeypatch):
    assert i18n.t("es", "errors.listNotFound", list_id="L1") == "No se encontró la lista 'L1'"
    assert i18n.t("xx", "errors.listNotFound", list_id="L1") == "List 'L1' not found"
    trimmed = json.loads(json.dumps(i18n.catalog("fr")))
    del trimmed["errors"]["listNotFound"]
    original = i18n.catalog
    monkeypatch.setattr(i18n, "catalog", lambda lang: trimmed if lang == "fr" else original(lang))
    assert i18n.t("fr", "errors.listNotFound", list_id="L1") == "List 'L1' not found"
    with pytest.raises(KeyError):
        i18n.t("en", "errors.noSuchKey")


# ── catalog parity ──────────────────────────────────────────────────────────────────────────────────────

def _flat(tree: dict, prefix: str = "") -> dict[str, str]:
    out: dict[str, str] = {}
    for key, value in tree.items():
        if not prefix and key == "_meta":
            continue
        if isinstance(value, dict):
            out.update(_flat(value, f"{prefix}{key}."))
        else:
            assert isinstance(value, str), (prefix + key, value)
            out[prefix + key] = value
    return out


def _placeholders(text: str) -> set[str]:
    return {field for _, field, _, _ in string.Formatter().parse(text) if field is not None}


@pytest.mark.parametrize("lang", [lang for lang in i18n.SUPPORTED if lang != "en"])
def test_catalog_has_the_english_keys_and_placeholders(lang):
    en = _flat(i18n.catalog("en"))
    other = _flat(i18n.catalog(lang))
    assert set(other) == set(en), (sorted(set(en) - set(other)), sorted(set(other) - set(en)))
    for key, text in en.items():
        assert _placeholders(other[key]) == _placeholders(text), (lang, key)
        assert other[key].strip(), (lang, key)
    # the administrator hint names the key file exactly in every language
    assert "<code>/data/state/access-key</code>" in other["access.lockedBody"]


def test_catalog_files_ship_with_the_package():
    import tomllib

    from tests.importgraph import REPO_ROOT

    pyproject = tomllib.loads((REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert pyproject["tool"]["setuptools"]["package-data"]["app"] == ["locales/*.json"]
    for lang in i18n.SUPPORTED:
        assert (REPO_ROOT / "app" / "locales" / f"{lang}.json").is_file()


# ── access-key pages ────────────────────────────────────────────────────────────────────────────────────

# The English pages as served before the catalog: English must stay byte-identical.
EN_LOCKED = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>LUC Analytics</title></head>
<body style="font-family: sans-serif; max-width: 40rem; margin: 4rem auto; line-height: 1.5">
<h1>Access key required</h1>
<p>This LUC Analytics server asks for an access key.
Open LUC Analytics from the "LUC Analytics" shortcut on your desktop or Start menu, or from the link you saved in your favorites.
If you have neither, run the installer again: it opens the app for you.
<br><small>Administrators: the key is in <code>/data/state/access-key</code>.</small></p></body></html>"""

EN_KEY_MISSING = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>LUC Analytics</title></head>
<body style="font-family: sans-serif; max-width: 40rem; margin: 4rem auto; line-height: 1.5">
<h1>Access key unavailable</h1>
<p>This LUC Analytics server requires an access key but can no longer read one (its key file may have
been deleted). Restart the server: it then generates a new key and prints a new link.</p></body></html>"""


@pytest.fixture
def locked(monkeypatch):
    monkeypatch.setenv(access.ENV_KEY, "k" * 24)
    return TestClient(create_app())


@pytest.fixture
def key_missing(monkeypatch):
    monkeypatch.delenv(access.ENV_KEY, raising=False)
    monkeypatch.delenv(access.BIND_HOST_ENV, raising=False)
    return TestClient(create_app(), base_url="http://192.168.1.10")


def test_locked_page_english_by_default(locked):
    r = locked.get("/")
    assert r.status_code == 401
    assert r.text == EN_LOCKED == access._LOCKED_PAGE
    assert locked.get("/api/attribution").json() == {"detail": "Access key required."}


def test_locked_page_spanish_via_accept_language(locked):
    r = locked.get("/lists", headers={"Accept-Language": "es-ES,es;q=0.9,en;q=0.8"})
    assert r.status_code == 401
    assert '<html lang="es">' in r.text
    assert "<h1>Se requiere la clave de acceso</h1>" in r.text
    assert "<title>LUC Analytics</title>" in r.text and "<code>/data/state/access-key</code>" in r.text
    api = locked.get("/api/attribution", headers={"Accept-Language": "es"})
    assert api.status_code == 401 and api.json() == {"detail": "Se requiere la clave de acceso."}


def test_locked_page_french_via_cookie_and_query(locked):
    locked.cookies.set(i18n.COOKIE, "fr")
    r = locked.get("/", headers={"Accept-Language": "es"})  # the cookie outranks Accept-Language
    assert r.status_code == 401
    assert '<html lang="fr">' in r.text and "<h1>Clé d'accès requise</h1>" in r.text
    assert locked.get("/api/lists").json() == {"detail": "Clé d'accès requise."}
    r = locked.get("/?lang=id")  # ?lang= outranks the cookie
    assert '<html lang="id">' in r.text and "<h1>Kunci akses diperlukan</h1>" in r.text


NOTICE_LANGS = [
    lang for lang in i18n.SUPPORTED if lang != i18n.DEFAULT
]


@pytest.mark.parametrize("lang", NOTICE_LANGS)
def test_machine_translated_pages_carry_the_notice(lang):
    notice = i18n.t(lang, "language.machineTranslatedNotice")
    assert f"<p><small>{notice}</small></p>" in access.locked_page(lang)
    assert f"<p><small>{notice}</small></p>" in access.key_missing_page(lang)
    assert f"<p><small>{notice}</small></p>" in access.welcome_page("http://127.0.0.1/?access_key=x", lang)


@pytest.mark.parametrize("lang", ["en"])
def test_english_pages_have_no_machine_translation_notice(lang):
    notice = i18n.t(lang, "language.machineTranslatedNotice")
    assert notice not in access.locked_page(lang)
    assert notice not in access.key_missing_page(lang)
    assert notice not in access.welcome_page("http://127.0.0.1/?access_key=x", lang)


def test_machine_translation_notice_follows_the_catalog_marker(monkeypatch):
    original = i18n.catalog
    translated = json.loads(json.dumps(original("es")))
    translated["_meta"]["mt"] = False
    monkeypatch.setattr(i18n, "catalog", lambda lang: translated if lang == "es" else original(lang))
    notice = i18n.t("es", "language.machineTranslatedNotice")
    assert notice not in access.locked_page("es")
    assert notice not in access.key_missing_page("es")
    assert notice not in access.welcome_page("http://127.0.0.1/?access_key=x", "es")


def test_key_missing_page_in_three_languages(key_missing):
    r = key_missing.get("/")
    assert r.status_code == 503 and r.text == EN_KEY_MISSING == access._KEY_MISSING_PAGE
    assert key_missing.get("/api/attribution").json() == {"detail": "Access key unavailable; restart the server."}
    es = key_missing.get("/", headers={"Accept-Language": "es"})
    assert es.status_code == 503
    assert '<html lang="es">' in es.text and "<h1>Clave de acceso no disponible</h1>" in es.text
    key_missing.cookies.set(i18n.COOKIE, "fr")
    fr = key_missing.get("/")
    assert '<html lang="fr">' in fr.text and "<h1>Clé d'accès indisponible</h1>" in fr.text
    assert key_missing.get("/api/attribution").json() == {"detail": "Clé d'accès indisponible ; redémarrez le serveur."}


# ── attribution and CSV export ──────────────────────────────────────────────────────────────────────────

def test_english_block_is_unchanged():
    lines = attribution.lines("post2020", DAY)
    assert lines[0] == "Global Nature Watch. 2026. World Resources Institute. Accessed on 2026-10-01."
    assert lines[1] == "Tree cover loss (CC BY 4.0)"
    assert lines[2].startswith("Hansen, M. C.")
    jrc = lines.index("JRC Global Forest Cover 2020 (Free of charge, without restriction of use "
                      "(Copernicus Regulation of the European Commission))")
    assert lines[jrc + 1].startswith("Bourgoin, C.")
    assert lines[-1] == ("Use of these data is subject to WRI's Special Terms of Use for GNW Self-Hosted Monitoring: "
                         + attribution.TERMS_URL)
    assert attribution.payload("post2020", DAY)["lang"] == "en"
    assert attribution.payload("post2020", DAY, lang="xx") == attribution.payload("post2020", DAY)  # unknown -> en


@pytest.mark.parametrize("lang,citation,tcl,terms_start", [
    ("es", "Global Nature Watch. 2026. World Resources Institute. Consultado el 2026-10-01.",
     "Pérdida de cobertura arbórea (CC BY 4.0)", "El uso de estos datos está sujeto"),
    ("id", "Global Nature Watch. 2026. World Resources Institute. Diakses pada 2026-10-01.",
     "Kehilangan tutupan pohon (CC BY 4.0)", "Penggunaan data ini tunduk"),
])
def test_block_and_payload_translated(lang, citation, tcl, terms_start):
    payload = attribution.payload("post2020", DAY, lang=lang)
    assert payload["lang"] == lang and payload["accessed_on"] == "2026-10-01"
    lines = payload["lines"]
    assert lines[0] == citation
    assert lines[1] == tcl  # the dataset heading (name and license), its citation nested beneath
    assert lines[2] == attribution._HANSEN_2013  # the reference itself is not translated
    assert lines[-2].startswith(terms_start) and lines[-2].endswith(": " + attribution.TERMS_URL)
    assert lines[-1] == i18n.t(lang, "attribution.machineTranslatedNote")
    assert payload["terms_url"] == attribution.TERMS_URL
    assert payload["method_note"] == lines[-3] == i18n.t(lang, "attribution.methodNote")
    assert "LUC Analytics" in payload["method_note"] and "post2020.py" in payload["method_note"]
    by_key = {d["key"]: d for d in payload["datasets"]}
    assert by_key["jrc"]["license"] == i18n.t(lang, "attribution.jrcLicense") != attribution.DATASETS["jrc"].license
    assert by_key["sbtn"]["license"] == "CC BY 4.0"
    assert by_key["jrc"]["citations"] == list(attribution.DATASETS["jrc"].citations)
    block = attribution.csv_block("post2020", DAY, lang=lang)
    # The machine header leads the block; the citation is the first comment line under it, in `lang`.
    assert attribution.comment_lines(block)[0] == citation
    assert block.split("\r\n")[0].startswith('"# luc-analytics-csv ')
    assert attribution.strip_csv_block("﻿" + block + "a,b\r\n1,2") == "﻿a,b\r\n1,2"


def test_attribution_routes_negotiate(client):
    en = client.get("/api/attribution").json()
    assert en["lang"] == "en" and en["lines"][0].startswith("Global Nature Watch. ")
    es = client.get("/api/attribution", params={"lang": "es", "analysis": "alerts"}).json()
    assert es["lang"] == "es" and "Consultado el" in es["lines"][0]
    assert es["accessed_on"] in es["lines"][0]
    by_accept = client.get("/api/attribution", headers={"Accept-Language": "pt-BR"}).json()
    assert by_accept["lang"] == "pt" and "Acessado em" in by_accept["lines"][0]
    assert client.get("/api/attribution", params={"lang": "klingon"}).status_code == 200
    demo = client.get("/api/lists/demo-001/attribution", params={"lang": "id"}).json()
    assert demo["synthetic"] is True and demo["lines"][0] == i18n.t("id", "attribution.syntheticNote")
    missing = client.get("/api/lists/nope/attribution", params={"lang": "fr"})
    assert missing.status_code == 404 and missing.json() == {"detail": "Liste 'nope' introuvable"}


@pytest.mark.parametrize("lang", ["es", "id"])
def test_list_export_block_follows_lang(client, lang):
    res = client.get("/api/lists/demo-001/export", params={"analysis": "post2020", "lang": lang})
    assert res.status_code == 200
    text = res.content.decode("utf-8-sig")
    block = attribution.comment_lines(text)
    assert block == [
        i18n.t(lang, "attribution.syntheticNote"),
        i18n.t(lang, "attribution.methodNote"),
        i18n.t(lang, "attribution.machineTranslatedNote"),
    ]
    english = client.get("/api/lists/demo-001/export", params={"analysis": "post2020"}).content.decode("utf-8-sig")
    # Only the block and the error explanation cell change. The explanation follows the export language, led by its
    # standard number (IMP3; the 2026-10-27 ruling: numbers lead any translated text). Every other cell -- the column
    # names and every value -- stays machine-readable and identical to the English export.
    localized_rows = _table_rows(text)
    english_rows = _table_rows(english)
    header = localized_rows[0]
    code_col, explanation_col = header.index("error_code"), header.index("explanation")
    # the demo list holds rows the run recorded no code for: their explanation is the 9002 sentence
    uncoded = [r for r in localized_rows[1:] if r[code_col] == "LEGACY_UNCODED"]
    assert uncoded
    english_by_id = {r[0]: r for r in english_rows[1:]}
    for row in uncoded:
        assert row[explanation_col] == f"9002 - {_standalone_explanation(lang)}"
        assert row[explanation_col] != english_by_id[row[0]][explanation_col]
    assert _with_cell_elided(localized_rows, explanation_col) == _with_cell_elided(english_rows, explanation_col)


def _table_rows(csv_text: str) -> list[list[str]]:
    """The export's table (no machine header, no attribution block) as rows of cells."""
    return list(csv.reader(attribution.strip_csv_block(csv_text).lstrip("\ufeff").splitlines()))


def _standalone_explanation(lang: str) -> str:
    """The catalog's sentence for the uncoded-failure code, standing alone as a list export writes it: the `Row {row}:`
    lead is dropped and the sentence is capitalized (a list's rows are locations, not lines of an uploaded file)."""
    template = i18n.t(lang, "importCsv.error.LEGACY_UNCODED")
    text = re.sub(r"^.*\{row\}\s*:\s*", "", template).strip()
    return text[:1].upper() + text[1:]


def _with_cell_elided(rows: list[list[str]], col: int) -> list[list[str]]:
    return [row[:col] + ["<elided>"] + row[col + 1:] for row in rows]


def test_data_used_sidecar_follows_lang(client):
    from app.results import vintage

    en = client.get("/api/lists/demo-001/export/data-used").content.decode()
    assert "vintage not recorded" in en and "(all)" in en
    es = client.get("/api/lists/demo-001/export/data-used", params={"lang": "es"}).content.decode()
    assert es.splitlines()[0] == en.splitlines()[0]  # the header is machine-readable
    assert "vigencia no registrada" in es and "(todos)" in es
    assert vintage.profile_label({"name": vintage.LATEST_PROFILE, "state": "modified"}) == "Latest (manifest) (modified)"
    assert vintage.profile_label({"name": vintage.LATEST_PROFILE, "state": "modified"}, "fr") == "Dernier (manifeste) (modifié)"
    assert vintage.profile_label({"name": "Mine", "state": "applied"}, "pt") == "Mine"


def test_list_and_location_error_details_follow_the_cookie(client):
    client.cookies.set(i18n.COOKIE, "pt")
    r = client.patch("/api/lists/demo-001", json={"name": "  "})
    assert r.status_code == 400 and r.json() == {"detail": "O nome da lista não pode ficar vazio"}
    r = client.patch("/api/lists/demo-001/locations/1", json={"annotation": "x" * 2001})
    assert r.status_code == 400 and r.json() == {"detail": "Anotação longa demais (máx. 2000 caracteres)"}
    r = client.get("/api/lists/demo-001/locations/99999/detail")
    assert r.status_code == 404 and r.json() == {"detail": "Local 99999 não encontrado na lista 'demo-001'"}
    client.cookies.delete(i18n.COOKIE)
    r = client.patch("/api/lists/demo-001", json={"name": "  "})
    assert r.json() == {"detail": "List name must not be empty"}
