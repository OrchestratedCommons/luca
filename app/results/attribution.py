# SPDX-License-Identifier: Apache-2.0

"""Data attribution: the one source of the citation text that travels with every output.

WRI's Terms of Use for GNW Self-Hosted Monitoring (paragraph J) and its attribution page require that
anyone who shares outputs built from the GNW datasets leads with the GNW citation, with the access date
filled in, and adds the citation of each dataset used. This module holds that text once. The CSV
exports, the PDF report (through `GET /api/attribution`) and the app's "Data sources" panel all read it,
so they cannot disagree. The wording follows DATA-ATTRIBUTION.md; change both together.

The block never suggests that WRI endorses this app or its results (Terms paragraph J): it names the
data and says the methods are adapted from WRI's published scripts.

The sentences and the dataset names are translated through the server catalog (app/locales/<lang>.json,
`lang` defaults to English, so the English text is unchanged). The bibliographic references (authors,
titles, journals, DOIs) are citations of published works and are never translated.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime

from app import i18n
from app.results import csv_format

# The English text, read from the catalog (the one source of every language).
GNW_CITATION = i18n.t("en", "attribution.gnwCitation")

METHOD_NOTE = i18n.t("en", "attribution.methodNote")

SYNTHETIC_NOTE = i18n.t("en", "attribution.syntheticNote")

TERMS_URL = "https://www.wri.org/about/legal/gnw-shm-tos"


@dataclass(frozen=True)
class ComponentCredit:
    """One component of a dataset (for example GLAD-L inside the integrated alerts), with its own citations."""

    key: str
    citations: tuple[str, ...]

    def display_name(self, lang: str = "en") -> str:
        return i18n.t(lang, f"attribution.components.{self.key}")


@dataclass(frozen=True)
class DatasetCredit:
    """A dataset's credit: its own citations, and/or the components that each carry theirs.

    A citation lives at exactly ONE level: a dataset with components lists its citations under them
    (`citations` is empty), so no citation is shown twice and none is attributed to the wrong component.
    """

    key: str
    name: str
    license: str
    citations: tuple[str, ...] = ()
    components: tuple[ComponentCredit, ...] = ()

    def display_name(self, lang: str = "en") -> str:
        return i18n.t(lang, f"attribution.datasets.{self.key}")

    def display_license(self, lang: str = "en") -> str:
        """The license in `lang`: an identifier such as "CC BY 4.0" stays as is; the JRC phrase is translated."""
        return i18n.t(lang, "attribution.jrcLicense") if self.license == _JRC_LICENSE else self.license


@dataclass(frozen=True)
class AttributionEntry:
    """One rendered line of the block, with its depth: 0 general, 1 dataset heading, 2 citation.

    The level is what every surface uses to nest the text (the footer's list, the CSV prefix, the PDF indent);
    the text itself carries no indentation, so no surface has to strip it back out.
    """

    level: int
    text: str

    def as_dict(self) -> dict:
        return {"level": self.level, "text": self.text}


_JRC_LICENSE = i18n.t("en", "attribution.jrcLicense")

_HANSEN_2013 = (
    "Hansen, M. C., P. V. Potapov, R. Moore, M. Hancher, S. A. Turubanova, A. Tyukavina, D. Thau, S. V. Stehman, "
    "S. J. Goetz, T. R. Loveland, A. Kommareddy, A. Egorov, L. Chini, C. O. Justice, and J. R. G. Townshend. 2013. "
    "“High-Resolution Global Maps of 21st-Century Forest Cover Change.” Science 342 (15 November): 850–53."
)

DATASETS: dict[str, DatasetCredit] = {
    c.key: c
    for c in (
        DatasetCredit("tcl", i18n.t("en", "attribution.datasets.tcl"), "CC BY 4.0", (_HANSEN_2013,)),
        DatasetCredit(
            "drivers", i18n.t("en", "attribution.datasets.drivers"), "CC BY 4.0",
            ("Sims, M.J., R. Stanimirova, A. Raichuk, M. Neumann, J. Richter, F. Follett, J. MacCarthy, K. Lister, "
             "C. Randle, L. Sloat, E. Esipova, J. Jupiter, C. Stanton, D. Morris, C.M. Slay, D. Purves, and N. Harris. "
             "2025. “Global Drivers of Forest Loss at 1 Km Resolution.” Environmental Research Letters 20 (7): "
             "074027. doi:10.1088/1748-9326/add606",),
        ),
        DatasetCredit(
            "sbtn", i18n.t("en", "attribution.datasets.sbtn"), "CC BY 4.0",
            ("Mazur, E., M. Sims, E. Goldman, M. Schneider, M. Daldoss Pirri, C.R. Beatty, F. Stolle, and M. Stevenson. "
             "2025. “Natural Lands Map – Technical Documentation Version 1.1.” Science Based Targets Network. "
             "https://sciencebasedtargetsnetwork.org/wp-content/uploads/2025/02/"
             "Technical-Guidance-2025-Step3-Land-v1_1-Natural-Lands-Map.pdf.",),
        ),
        DatasetCredit(
            "jrc", i18n.t("en", "attribution.datasets.jrc"), _JRC_LICENSE,
            ("Bourgoin, C., A. Verhegghen, S. Carboni, I. Ameztoy, L. Degreve, S. Fritz, M. Herold, N. Tsendbazar, "
             "M. Lesiv, F. Achard, and R. Colditz. 2026. \"GFC2020: a global map of forest land use for year 2020 to "
             "support the EU Deforestation Regulation.\" Earth System Science Data 18 (2): 1331-1365. "
             "https://doi.org/10.5194/essd-18-1331-2026.",),
        ),
        DatasetCredit(
            "emissions", i18n.t("en", "attribution.datasets.emissions"), "CC BY 4.0",
            ("Harris, N. L., et al. (2021). “Global maps of twenty-first century forest carbon fluxes.” Nature Climate "
             "Change, 11, 234–240. https://doi.org/10.1038/s41558-020-00976-6.",
             "Gibbs, D. A., Rose, M., Grassi, G., Melo, J., Rossi, S., Heinrich, V., and Harris, N. L. (2025). "
             "“Revised and updated geospatial monitoring of 21st century forest carbon fluxes.” Earth System Science "
             "Data, 17, 1217–1243. https://doi.org/10.5194/essd-17-1217-2025.",),
        ),
        DatasetCredit(
            "alerts", i18n.t("en", "attribution.datasets.alerts"), "CC BY 4.0",
            components=(
                ComponentCredit(
                    "integrated",
                    ("Reiche, J., J. Balling, A.H. Pickens, R.N. Masolele, A. Berger, M.J. Weisse, D. Mannarino, Y. Gou, "
                     "B. Slagter, G. Donchyts, and S. Carter. 2024. “Integrating satellite-based forest disturbance "
                     "alerts improves detection timeliness and confidence.” Environmental Research Letters 19 (5): 054011.",),
                ),
                ComponentCredit(
                    "gladl",
                    ("Hansen, M.C., A. Krylov, A. Tyukavina, P.V. Potapov, S. Turubanova, B. Zutta, S. Ifo, B. Margono, "
                     "F. Stolle, and R. Moore. 2016. \"Humid tropical forest disturbance alerts using Landsat data.\" "
                     "Environmental Research Letters 11 (3): 034008.",),
                ),
                ComponentCredit(
                    "glads2",
                    ("Weisse, M., A. Berger, J. Webb, and A. Pickens. 2021. \"Higher Resolution Alerts Offer More Detailed "
                     "Picture of Forest Loss.\" Global Forest Watch (blog), May 12, 2021.",),
                ),
                ComponentCredit(
                    "radd",
                    ("Reiche, J., A. Mullissa, B. Slagter, Y. Gou, N.-E. Tsendbazar, C. Odongo-Braun, A. Vollrath, "
                     "M.J. Weisse, F. Stolle, A. Pickens, G. Donchyts, N. Clinton, N. Gorelick, and M. Herold. 2021. "
                     "\"Forest disturbance alerts for the Congo Basin using Sentinel-1.\" Environmental Research Letters "
                     "16 (2): 024005.",),
                ),
                ComponentCredit(
                    "distalert",
                    ("Hansen, M. 2024. \"OPERA Land Surface Disturbance Alert from Harmonized Landsat Sentinel-2 product "
                     "(Version 1).\" NASA Land Processes Distributed Active Archive Center. "
                     "https://doi.org/10.5067/SNWG/OPERA_L3_DIST-ALERT-HLS_V1.001 .",
                     "Pickens, A.H., M.C. Hansen, Z. Song, A. Poulson, A. Komarova, A. Baggett, T. Kerr, A. Mikus, "
                     "C. Ortiz Dominguez, A. Tyukavina, and A. Lima. 2025. \"Rapid monitoring of global land change.\" "
                     "Nature Communications 16 (1): 8948. https://doi.org/10.1038/s41467-025-64014-9.",),
                ),
            ),
        ),
    )
}

# Which datasets each output draws on. The post-2020 analysis reads tree cover loss, the two forest
# baselines and the drivers layer; the alerts analysis reads the integrated alerts inside the same two
# baselines; a location detail export carries both. LandMark is not read by this app.
ANALYSIS_DATASETS: dict[str, tuple[str, ...]] = {
    "post2020": ("tcl", "sbtn", "jrc", "drivers"),
    "alerts": ("alerts", "sbtn", "jrc"),
    "detail": ("tcl", "sbtn", "jrc", "drivers", "alerts"),
    # the emissions-factor analysis reads the filtered tree cover loss layer and the gross-emissions layers; the
    # location detail export of a list that opted in carries it beside the others
    "ef": ("tcl", "emissions"),
    "detail_ef": ("tcl", "sbtn", "jrc", "drivers", "alerts", "emissions"),
}


def is_synthetic(dataset_version: str | None) -> bool:
    """A list seeded with synthetic demo data (see app/results/seed.py) read no WRI dataset."""
    return isinstance(dataset_version, str) and dataset_version.startswith("demo-synthetic")


def accessed_on(list_meta: dict | None, today: date | None = None) -> date:
    """The date the list's data was read: the end of its last run, else its last run, else today."""
    for field in ("run_finished_at", "run_started_at", "last_run"):
        value = (list_meta or {}).get(field)
        if isinstance(value, datetime):
            return value.date()
        if isinstance(value, date):
            return value
        if isinstance(value, str) and len(value) >= 10:
            try:
                return date.fromisoformat(value[:10])
            except ValueError:
                continue
    return today or date.today()


def entries(analysis: str, accessed: date, *, synthetic: bool = False, lang: str = "en") -> list[AttributionEntry]:
    """The attribution block as a hierarchy: the general lines, then each dataset with its citations nested.

    Levels: 0 a general line (the GNW citation, the method note, the Terms line); 1 a dataset heading, which
    carries the dataset name and its license; 2 a citation, led by its component's name when the dataset has
    components. The order of `ANALYSIS_DATASETS` and of `components` is the order every surface renders.
    """
    method_note = i18n.t(lang, "attribution.methodNote")
    if synthetic:
        out = [
            AttributionEntry(0, i18n.t(lang, "attribution.syntheticNote")),
            AttributionEntry(0, method_note),
        ]
    else:
        out = [AttributionEntry(0, i18n.t(lang, "attribution.gnwCitation", year=accessed.year, date=accessed.isoformat()))]
        for key in ANALYSIS_DATASETS.get(analysis, ANALYSIS_DATASETS["detail"]):
            credit = DATASETS[key]
            out.append(AttributionEntry(1, f"{credit.display_name(lang)} ({credit.display_license(lang)})"))
            out.extend(AttributionEntry(2, c) for c in credit.citations)
            for component in credit.components:
                label = component.display_name(lang)
                out.extend(AttributionEntry(2, f"{label}: {c}") for c in component.citations)
        out.append(AttributionEntry(0, method_note))
        out.append(AttributionEntry(0, i18n.t(lang, "attribution.termsLine", url=TERMS_URL)))
    if i18n.is_machine_translated(lang):
        out.append(AttributionEntry(0, i18n.t(lang, "attribution.machineTranslatedNote")))
    return out


def lines(analysis: str, accessed: date, *, synthetic: bool = False, lang: str = "en") -> list[str]:
    """The block's texts in order, without their level: the plain-text view of `entries`."""
    return [entry.text for entry in entries(analysis, accessed, synthetic=synthetic, lang=lang)]


# The readable prefix a comment line carries for its level: a dataset heading is flush, a citation is indented.
_CSV_PREFIX = {0: "", 1: "", 2: "  "}


def csv_block(
    analysis: str,
    accessed: date,
    *,
    synthetic: bool = False,
    lang: str = "en",
    dialect: csv_format.CsvDialect = csv_format.DEFAULT,
) -> str:
    """The block as CSV comment lines, placed before the header row: the machine header first, then one line per
    attribution statement, each written as ONE quoted field so a spreadsheet keeps it in column A.

    EVERY line is quoted, not only the ones that carry the separator: a citation line carries commas (author lists),
    a semicolon-dialect data row carries semicolons, and a reader may guess the wrong separator — a quoted line is one
    field in all of those cases. Quoting is RFC-4180 (`csv_format.comment_cell`), so the cell is one field in Excel,
    LibreOffice and Numbers. The citation text itself is untouched: changing its punctuation would alter a required
    attribution.

    The machine header names the preamble length and the dialect (see `csv_format.stamp_line`), so a program reads
    the file without guessing: it is why `pandas.read_csv(comment="#")` is no longer the way in (the quote comes
    first), and what replaces it.
    """
    rows = ["# " + _CSV_PREFIX.get(entry.level, "") + entry.text
            for entry in entries(analysis, accessed, synthetic=synthetic, lang=lang)]
    stamp = csv_format.stamp_line(dialect, preamble=len(rows) + 1, lang=lang)
    return "".join(csv_format.comment_cell(row) + "\r\n" for row in [stamp, *rows])


# A whole quoted field: the comment lines this module writes. A DATA row whose first cell is quoted has more cells
# after the closing quote, so it never matches, and is never mistaken for a comment.
_QUOTED_FIELD = re.compile(r'^"((?:[^"]|"")*)"$')


def _comment_payload(line: str) -> str | None:
    """The text of a comment line (its `# ` prefix included), or None for any other line.

    Accepts both forms: the current one-quoted-field form and the bare `# ...` form every earlier release wrote.
    """
    line = line.lstrip(csv_format.BOM).rstrip("\r\n")
    match = _QUOTED_FIELD.match(line)
    body = match.group(1).replace('""', '"') if match else line
    return body if body.startswith("# ") else None


def comment_lines(text: str) -> list[str]:
    """The attribution lines of an export, WITHOUT their `# ` prefix and without the machine header — the inverse of
    `csv_block` for a reader that wants the text rather than the table."""
    out = []
    for line in text.splitlines():
        payload = _comment_payload(line)
        if payload is None or payload.startswith(csv_format.STAMP_TAG):
            continue
        out.append(payload[len("# "):])
    return out


def payload(analysis: str, accessed: date, *, synthetic: bool = False, lang: str = "en") -> dict:
    """The JSON shape served by GET /api/attribution (PDF report and the Data sources panel).

    `entries` is the rendered hierarchy (level + text) every surface draws from; `datasets` is the same
    hierarchy structured (a dataset, its own citations, and its components' citations) for a surface that
    nests it as elements; `lines` is the texts alone, kept for a consumer that wants plain text.
    """
    lang = i18n.resolve_language(lang)
    keys = () if synthetic else ANALYSIS_DATASETS.get(analysis, ANALYSIS_DATASETS["detail"])
    rendered = entries(analysis, accessed, synthetic=synthetic, lang=lang)
    return {
        "accessed_on": accessed.isoformat(),
        "synthetic": synthetic,
        "lang": lang,
        "entries": [entry.as_dict() for entry in rendered],
        "lines": [entry.text for entry in rendered],
        "datasets": [
            {"key": k, "name": DATASETS[k].display_name(lang), "license": DATASETS[k].display_license(lang),
             "citations": list(DATASETS[k].citations),
             "components": [
                 {"key": component.key, "name": component.display_name(lang),
                  "citations": list(component.citations)}
                 for component in DATASETS[k].components
             ]}
            for k in keys
        ],
        "method_note": i18n.t(lang, "attribution.methodNote"),
        "terms_url": TERMS_URL,
    }


def strip_csv_block(text: str) -> str:
    """The CSV without its machine header and attribution block (the inverse of `csv_block`), for readers that parse
    the table. A leading byte-order mark is kept in front of the header row."""
    bom = "\ufeff" if text.startswith("\ufeff") else ""
    kept = [line for line in text[len(bom):].splitlines(keepends=True) if _comment_payload(line) is None]
    return bom + "".join(kept)
