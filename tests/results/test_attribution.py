# SPDX-License-Identifier: Apache-2.0
"""The attribution block (app/results/attribution.py): GNW citation first with the access date, then the
citation of each dataset the output used; the same text in CSV exports and on GET /api/attribution."""
from __future__ import annotations

import csv
import io
import json
import re
from datetime import date, datetime
from pathlib import Path

import pytest

from app import i18n
from app.results import attribution as a
from app.results import csv_format

DAY = date(2026, 10, 1)


def test_gnw_citation_leads_with_the_access_date():
    lines = a.lines("post2020", DAY)
    assert lines[0] == "Global Nature Watch. 2026. World Resources Institute. Accessed on 2026-10-01."
    assert lines[-1].endswith(a.TERMS_URL)


@pytest.mark.parametrize("analysis,must,must_not", [
    ("post2020", ["Hansen, M. C.", "Sims, M.J.", "Mazur, E.", "Bourgoin, C."], ["Reiche, J., J. Balling"]),
    ("alerts", ["Reiche, J., J. Balling", "Pickens, A.H.", "Mazur, E.", "Bourgoin, C."], ["Sims, M.J."]),
    ("detail", ["Hansen, M. C.", "Sims, M.J.", "Reiche, J., J. Balling"], []),
])
def test_each_output_cites_the_datasets_it_used(analysis, must, must_not):
    text = "\n".join(a.lines(analysis, DAY))
    for author in must:
        assert author in text, author
    for author in must_not:
        assert author not in text, author
    assert "LandMark" not in text  # the app does not read LandMark


def test_synthetic_list_cites_no_wri_data():
    lines = a.lines("post2020", DAY, synthetic=True)
    assert lines == [a.SYNTHETIC_NOTE, a.METHOD_NOTE]
    assert a.is_synthetic("demo-synthetic-v1") and not a.is_synthetic('{"__vintage__": 1}') and not a.is_synthetic(None)


def test_access_date_prefers_the_end_of_the_run():
    meta = {"run_finished_at": datetime(2026, 9, 3, 12), "run_started_at": "2026-09-02T10:00:00", "last_run": "2026-09-01"}
    assert a.accessed_on(meta) == date(2026, 9, 3)
    assert a.accessed_on({"run_started_at": "2026-09-02T10:00:00"}) == date(2026, 9, 2)
    assert a.accessed_on(None, today=DAY) == DAY


def test_csv_block_round_trip():
    """The block leads with the machine header, every comment line is ONE quoted field, and the inverse strips both."""
    table = "﻿a,b\r\n1,2"
    block = a.csv_block("alerts", DAY)
    with_block = "﻿" + block + table[1:]

    stamp = csv_format.parse_stamp(block.split("\r\n")[0])
    assert (stamp["delimiter"], stamp["decimal"]) == (",", ".")
    block_lines = block.rstrip("\r\n").split("\r\n")
    assert int(stamp["preamble"]) == len(block_lines)  # every block line, then the header row
    # every block line is ONE field in this dialect, and every line is quoted (not only the ones holding a comma)
    assert all(len(row) == 1 for row in csv.reader(io.StringIO("\r\n".join(block_lines))))
    assert all(line.startswith('"# ') for line in block_lines), block_lines[:2]
    assert a.comment_lines(with_block)[0] == "Global Nature Watch. 2026. World Resources Institute. Accessed on 2026-10-01."
    assert a.strip_csv_block(with_block) == table


def test_attribution_route(client):
    general = client.get("/api/attribution").json()
    assert general["lines"][0].startswith("Global Nature Watch. ")
    demo = client.get("/api/lists/demo-001/attribution", params={"analysis": "alerts"}).json()
    assert demo["synthetic"] is True and demo["datasets"] == []
    assert client.get("/api/lists/nope/attribution").status_code == 404
    assert client.get("/api/attribution", params={"analysis": "bogus"}).status_code == 400


def test_payload_nests_the_alerts_components_under_one_dataset():
    """The hierarchy the operator asked for: one dataset heading, its components, and each component's citations."""
    alerts = next(d for d in a.payload("alerts", DAY)["datasets"] if d["key"] == "alerts")
    assert alerts["name"] == "Global Integrated Disturbance Alerts"
    assert alerts["license"] == "CC BY 4.0"
    assert alerts["citations"] == []  # a citation lives at exactly one level
    assert [c["key"] for c in alerts["components"]] == ["integrated", "gladl", "glads2", "radd", "distalert"]
    by_key = {c["key"]: c for c in alerts["components"]}
    assert by_key["integrated"]["citations"][0].startswith("Reiche, J., J. Balling")
    assert by_key["gladl"]["citations"][0].startswith("Hansen, M.C., A. Krylov")
    assert by_key["glads2"]["citations"][0].startswith("Weisse, M.")
    assert by_key["radd"]["citations"][0].startswith("Reiche, J., A. Mullissa")
    assert len(by_key["distalert"]["citations"]) == 2
    assert by_key["distalert"]["citations"][0].startswith("Hansen, M. 2024.")
    assert by_key["distalert"]["citations"][1].startswith("Pickens, A.H.")


def test_entries_carry_the_hierarchy_levels_and_order():
    entries = a.entries("alerts", DAY)
    assert entries[0].level == 0 and entries[0].text.startswith("Global Nature Watch. ")
    heading = "Global Integrated Disturbance Alerts (CC BY 4.0)"
    positions = [i for i, entry in enumerate(entries) if entry.text == heading]
    assert len(positions) == 1, "the dataset heading appears once, never in front of each citation"
    start = positions[0]
    assert entries[start].level == 1
    nested = entries[start + 1:start + 7]
    assert [entry.level for entry in nested] == [2] * 6
    assert [entry.text.split(": ")[0] for entry in nested] == [
        "Integrated Alerts", "GLAD-L", "GLAD-S2", "RADD", "DIST-ALERT", "DIST-ALERT",
    ]
    # the next dataset heading follows the alerts block, and the general lines close the block
    assert entries[start + 7].level == 1 and entries[start + 7].text == "SBTN Natural Forest (CC BY 4.0)"
    assert entries[-2].level == 0 and entries[-1].level == 0


@pytest.mark.parametrize("dialect", [csv_format.COMMA, csv_format.SEMICOLON], ids=lambda d: d.name)
def test_csv_preamble_shows_the_hierarchy_in_one_cell_per_line(dialect):
    block = a.csv_block("alerts", DAY, dialect=dialect)
    texts = a.comment_lines(block)
    start = texts.index("Global Integrated Disturbance Alerts (CC BY 4.0)")
    assert texts[start + 1].startswith("  Integrated Alerts: Reiche, J.")
    assert texts[start + 2].startswith("  GLAD-L: Hansen, M.C.")
    assert texts[start + 5].startswith("  DIST-ALERT: Hansen, M. 2024.")
    assert texts[start + 6].startswith("  DIST-ALERT: Pickens, A.H.")
    # every preamble line is ONE cell, whatever separator a reader guesses
    for reader_delimiter in (",", ";", "\t"):
        rows = list(csv.reader(io.StringIO(block), delimiter=reader_delimiter))
        assert all(len(row) == 1 for row in rows), reader_delimiter
    stamp = csv_format.parse_stamp(block.split("\r\n")[0])
    assert int(stamp["preamble"]) == len(block.rstrip("\r\n").split("\r\n"))


@pytest.mark.parametrize("dialect", [csv_format.COMMA, csv_format.SEMICOLON], ids=lambda d: d.name)
def test_read_export_round_trips_the_hierarchical_preamble(dialect):
    """The reader still lands exactly on the header row: the hierarchy adds lines, not a parsing change."""
    text = a.csv_block("alerts", DAY, dialect=dialect) + csv_format.to_csv(
        [["location_id", "location_name"], ["1", "Acme, Inc."]], dialect
    )
    fields, rows = csv_format.read_export(io.BytesIO(text.encode("utf-8")))
    assert fields["delimiter"] == dialect.delimiter
    assert rows[0] == ["location_id", "location_name"]
    assert rows[1] == ["1", "Acme, Inc."]


# ── Same datasets everywhere ─────────────────────────────────────────────────────────────────────────────────────
# The panel and the PDF report read GET /api/attribution (`payload`); the CSV exports carry `csv_block`. For every
# analysis both must credit exactly ANALYSIS_DATASETS[analysis], in that order. The web side keeps one test copy of
# that dict (web/src/api/attribution.efDatasets.test.ts, `analysisDatasets`) for its offline PDF fallback test; it
# must equal the dict.
_ROOT = Path(__file__).resolve().parents[2]
_HEADINGS = {k: f"{c.display_name()} ({c.display_license()})" for k, c in a.DATASETS.items()}


def _credited(texts):
    """The dataset keys whose heading line appears in `texts`, in the order they appear."""
    by_heading = {h: k for k, h in _HEADINGS.items()}
    return [by_heading[t.strip()] for t in texts if t.strip() in by_heading]


@pytest.mark.parametrize("analysis", sorted(a.ANALYSIS_DATASETS))
def test_panel_pdf_and_csv_credit_the_same_datasets(analysis):
    expected = list(a.ANALYSIS_DATASETS[analysis])
    served = a.payload(analysis, DAY)
    assert [d["key"] for d in served["datasets"]] == expected
    assert _credited(served["lines"]) == expected
    assert _credited(a.comment_lines(a.csv_block(analysis, DAY))) == expected


def test_the_panel_asks_for_the_block_that_lists_every_dataset():
    every = set().union(*a.ANALYSIS_DATASETS.values())
    assert set(a.ANALYSIS_DATASETS["detail_ef"]) == every == set(a.DATASETS)
    footer = (_ROOT / "web/src/components/DataSourcesFooter.tsx").read_text(encoding="utf-8")
    assert "getAttribution(undefined, 'detail_ef')" in footer


def test_the_web_copies_name_the_same_analyses_and_datasets():
    web_test = (_ROOT / "web/src/api/attribution.efDatasets.test.ts").read_text(encoding="utf-8")
    copy = re.search(r"^const analysisDatasets: Record<string, string\[\]> = (\{.*\});$", web_test, re.M)
    assert copy and json.loads(copy.group(1)) == {k: list(v) for k, v in a.ANALYSIS_DATASETS.items()}
    client = (_ROOT / "web/src/api/attribution.ts").read_text(encoding="utf-8")
    union = re.search(r"export type AttributionAnalysis = ([^;]+);", client)
    assert union and set(re.findall(r"'([a-z0-9_]+)'", union.group(1))) == set(a.ANALYSIS_DATASETS)

@pytest.mark.parametrize("lang", ["es", "fr", "id", "pt"])
@pytest.mark.parametrize("analysis", ["detail", "ef"])
@pytest.mark.parametrize("synthetic", [False, True])
def test_machine_translated_export_ends_with_the_notice_and_counts_it(lang, analysis, synthetic):
    entries = a.entries(analysis, DAY, synthetic=synthetic, lang=lang)
    note = i18n.t(lang, "attribution.machineTranslatedNote")
    assert entries[-1].level == 0 and entries[-1].text == note
    block = a.csv_block(analysis, DAY, synthetic=synthetic, lang=lang)
    stamp = csv_format.parse_stamp(block.split("\r\n")[0])
    assert int(stamp["preamble"]) == len(block.rstrip("\r\n").split("\r\n"))
    assert a.comment_lines(block)[-1] == note


def test_english_export_does_not_carry_the_notice():
    note = i18n.t("en", "attribution.machineTranslatedNote")
    assert note not in a.lines("detail", DAY)
    assert note not in a.lines("detail", DAY, synthetic=True)
    assert note not in a.comment_lines(a.csv_block("detail", DAY))
