# SPDX-License-Identifier: Apache-2.0
"""The user guide keeps the same page set and heading structure in every language, and pins the list-update text."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GUIDE = ROOT / "docs" / "user-guide"
LANGS = ("es", "fr", "id", "pt")
FENCE = re.compile(r"^\s*(```|~~~)")
HEADING = re.compile(r"^(#{1,6})\s")


def heading_levels(text: str) -> list[int]:
    levels: list[int] = []
    in_fence = False
    for line in text.splitlines():
        if FENCE.match(line):
            in_fence = not in_fence
            continue
        if not in_fence:
            match = HEADING.match(line)
            if match:
                levels.append(len(match.group(1)))
    return levels


def parity_failures(en_dir: Path, lang_dir: Path) -> list[str]:
    problems: list[str] = []
    pages = sorted(path.name for path in en_dir.glob("*.md") if path.name != "STYLE.md")
    for name in pages:
        translated = lang_dir / name
        if not translated.is_file():
            problems.append(f"missing file: {translated}")
            continue
        expected = heading_levels((en_dir / name).read_text(encoding="utf-8"))
        actual = heading_levels(translated.read_text(encoding="utf-8"))
        if actual != expected:
            problems.append(f"heading levels differ: {translated}: {actual} != {expected}")
    return problems


def test_every_guide_page_has_the_same_heading_levels_in_every_language():
    for lang in LANGS:
        assert parity_failures(GUIDE, GUIDE / lang) == []


def test_heading_parity_negative_controls(tmp_path):
    en = tmp_path / "en"
    translated = tmp_path / "es"
    en.mkdir()
    translated.mkdir()
    base = "# Page\n\n## Section\n\n### Detail\n"
    (en / "page.md").write_text(base, encoding="utf-8")
    (translated / "page.md").write_text(base, encoding="utf-8")
    assert parity_failures(en, translated) == []

    (translated / "page.md").write_text("# Page\n\n## Section\n", encoding="utf-8")
    assert parity_failures(en, translated) != []

    (translated / "page.md").write_text(base + "\n### Extra\n", encoding="utf-8")
    assert parity_failures(en, translated) != []

    (translated / "page.md").write_text("# Page\n\n### Section\n\n### Detail\n", encoding="utf-8")
    assert parity_failures(en, translated) != []

    (translated / "page.md").write_text(base + "\n```\n# comment\n```\n", encoding="utf-8")
    assert parity_failures(en, translated) == []


@pytest.mark.parametrize("lang, heading, jrc_sentence, settings_page, analysis_page", [
    ("en", "### Saved setups",
     "JRC Global Forest Cover 2020 does not distinguish natural from planted forest.",
     "06-settings.md", "03-analysis-and-results.md"),
    ("es", "### Configuraciones guardadas",
     "La Cobertura forestal mundial JRC 2020 no distingue entre bosque natural y bosque plantado.",
     "es/06-settings.md", "es/03-analysis-and-results.md"),
    ("fr", "### Configurations enregistrées",
     "Le Couvert forestier mondial JRC 2020 ne distingue pas la forêt naturelle de la forêt plantée.",
     "fr/06-settings.md", "fr/03-analysis-and-results.md"),
    ("id", "### Pengaturan tersimpan",
     "Tutupan hutan global JRC 2020 tidak membedakan hutan alam dari hutan tanaman.",
     "id/06-settings.md", "id/03-analysis-and-results.md"),
    ("pt", "### Configurações salvas",
     "A Cobertura florestal global JRC 2020 não distingue floresta natural de floresta plantada.",
     "pt/06-settings.md", "pt/03-analysis-and-results.md"),
])
def test_saved_setups_heading_and_jrc_sentence(lang, heading, jrc_sentence, settings_page, analysis_page):
    assert heading in (GUIDE / settings_page).read_text(encoding="utf-8")
    assert jrc_sentence in (GUIDE / analysis_page).read_text(encoding="utf-8")


def test_removed_option_and_forest_types_are_absent_from_every_guide_page():
    for page in GUIDE.rglob("*.md"):
        text = page.read_text(encoding="utf-8")
        assert "Follow the latest manifest entry" not in text, page
        assert "Global Forest Types" not in text, page

def _locale_string(lang: str, namespace: str, key: str) -> str:
    path = ROOT / "web" / "src" / "locales" / lang / f"{namespace}.json"
    value = json.loads(path.read_text(encoding="utf-8"))
    for part in key.split("."):
        value = value[part]
    return value


def _guide_texts() -> dict[str, str]:
    return {path.relative_to(GUIDE).as_posix(): path.read_text(encoding="utf-8") for path in GUIDE.rglob("*.md")}


def _update_all_label_failures(texts: dict[str, str]) -> list[str]:
    problems: list[str] = []
    for path, text in sorted(texts.items()):
        if "Update all to latest" in text:
            problems.append(f"old button label remains: {path}")
    for lang in ("en", "es", "fr", "id", "pt"):
        page = "06-settings.md" if lang == "en" else f"{lang}/06-settings.md"
        text = texts.get(page, "")
        for label in (
            _locale_string(lang, "common", "settings.wizard.optionB"),
            _locale_string(lang, "common", "settings.card.change"),
        ):
            if label not in text:
                problems.append(f"{lang}: {page} does not quote {label!r}")
    return problems


def _status_on_by_global_failures(texts: dict[str, str]) -> list[str]:
    problems: list[str] = []
    for lang in ("en", "es", "fr", "id", "pt"):
        page = "02-lists.md" if lang == "en" else f"{lang}/02-lists.md"
        expected = _locale_string(lang, "lists", "rerun.latest.statusOnByGlobal")
        if expected not in texts.get(page, ""):
            problems.append(f"{lang}: {page} does not quote rerun.latest.statusOnByGlobal")
    return problems


def test_no_old_update_all_label_and_each_language_quotes_settings_labels():
    assert _update_all_label_failures(_guide_texts()) == []


def test_update_all_label_check_negative_controls():
    texts = _guide_texts()
    texts["es/06-settings.md"] += "\nUpdate all to latest\n"
    assert _update_all_label_failures(texts) != []

    texts = _guide_texts()
    label = _locale_string("fr", "common", "settings.wizard.optionB")
    texts["fr/06-settings.md"] = texts["fr/06-settings.md"].replace(label, "")
    assert _update_all_label_failures(texts) != []


def test_each_language_lists_page_quotes_locked_global_status():
    assert _status_on_by_global_failures(_guide_texts()) == []


def test_locked_global_status_check_negative_control():
    texts = _guide_texts()
    quote = _locale_string("fr", "lists", "rerun.latest.statusOnByGlobal")
    texts["fr/02-lists.md"] = texts["fr/02-lists.md"].replace(quote, "")
    assert _status_on_by_global_failures(texts) != []


_LOCAL_COPY_HEADINGS = {
    "en": "### Keeping a dataset on this computer under Latest",
    "es": "### Conservar un conjunto de datos en este equipo con Último",
    "fr": "### Conserver un jeu de données sur cet ordinateur avec Dernier",
    "id": "### Menyimpan set data di komputer ini dengan Terbaru",
    "pt": "### Manter um conjunto de dados neste computador com Mais recente",
}


def _settings_page(lang: str) -> str:
    return "06-settings.md" if lang == "en" else f"{lang}/06-settings.md"


def _local_copy_section(text: str, heading: str) -> str:
    lines = text.splitlines()
    start = lines.index(heading)
    end = len(lines)
    for index in range(start + 1, len(lines)):
        if HEADING.match(lines[index]):
            end = index
            break
    return "\n".join(lines[start:end])


def _local_copy_sections() -> dict[str, str]:
    sections: dict[str, str] = {}
    for lang in ("en", "es", "fr", "id", "pt"):
        page = GUIDE / _settings_page(lang)
        sections[lang] = _local_copy_section(
            page.read_text(encoding="utf-8"), _LOCAL_COPY_HEADINGS[lang]
        )
    return sections


def _local_copy_step_failures(sections: dict[str, str]) -> list[str]:
    problems: list[str] = []
    for lang, section in sections.items():
        steps = re.findall(r"(?m)^(\d+)\.\s", section)
        if steps != ["1", "2", "3", "4", "5"]:
            problems.append(f"{lang}: ordered list is {steps!r}")
        for key in (
            "settings.wizard.cancel",
            "settings.card.change",
            "settings.wizard.optionB",
        ):
            label = _locale_string(lang, "common", key)
            if label not in section:
                problems.append(f"{lang}: section does not quote {key} ({label!r})")
    return problems


def _local_copy_note_failures(sections: dict[str, str]) -> list[str]:
    problems: list[str] = []
    for lang, section in sections.items():
        for key in ("settings.profiles.rowOlderLocal", "settings.profiles.fromS3"):
            label = _locale_string(lang, "common", key)
            if key.endswith("fromS3"):
                label = label.removesuffix(" $")
            if label not in section:
                problems.append(f"{lang}: section does not quote {key} ({label!r})")
    en = sections.get("en", "")
    for old in ("no copy on this computer is confirmed", "the confirmation says so"):
        if old in en:
            problems.append(f"en: section still contains {old!r}")
    return problems


def _local_copy_heading_failures(sections: dict[str, str]) -> list[str]:
    problems: list[str] = []
    for lang, heading in _LOCAL_COPY_HEADINGS.items():
        section = sections.get(lang, "")
        first_line = section.splitlines()[0] if section else ""
        if first_line != heading:
            problems.append(f"{lang}: heading is {first_line!r}, expected {heading!r}")
    return problems


def test_local_copy_guidance_has_five_steps_and_labels_in_every_language():
    assert _local_copy_step_failures(_local_copy_sections()) == []


def test_local_copy_guidance_quotes_the_confirmation_notes():
    assert _local_copy_note_failures(_local_copy_sections()) == []


def test_local_copy_guidance_heading_slugs_are_unchanged():
    assert _local_copy_heading_failures(_local_copy_sections()) == []


def test_changelog_says_machine_translated_with_contact_address():
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    assert "machine-translated; corrections are welcome at info@orchestratedcommons.org" in changelog
    assert "translated with AI assistance" not in changelog


def test_local_copy_guidance_negative_controls():
    sections = _local_copy_sections()
    sections["fr"] = re.sub(r"(?m)^5\. .*\n?", "", sections["fr"], count=1)
    assert _local_copy_step_failures(sections) != []

    sections = _local_copy_sections()
    sections["id"] += (
        ' Salinan yang tidak dikonfirmasi pindah ke WRI daring ($ per analisis), '
        'dan konfirmasi menyebutkannya: "tidak ada salinan".'
    )
    sections["id"] = sections["id"].replace(
        _locale_string("id", "common", "settings.profiles.rowOlderLocal"), ""
    )
    assert _local_copy_note_failures(sections) != []

    sections = _local_copy_sections()
    sections["es"] = sections["es"].replace(_LOCAL_COPY_HEADINGS["es"], "### Otra cabecera", 1)
    assert _local_copy_heading_failures(sections) != []
