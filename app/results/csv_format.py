# SPDX-License-Identifier: Apache-2.0

"""The CSV dialect of a spreadsheet-facing export: the cell writer, the dialect tokens and the machine header.

A LUC Analytics CSV export is read by two kinds of reader at once, a spreadsheet (Excel, LibreOffice, Numbers) and a
program. The dialect is ONE of two, and it is stated in the file:

- `comma`     separator `,`, decimal mark `.` — what every release before this one wrote, and the default.
- `semicolon` separator `;`, decimal mark `,` — what a spreadsheet running in a decimal-comma locale (pt-BR, es-CO,
  fr, id) expects: with `,` as the separator those locales split every number at its decimal mark.

The FIRST line of every export is a machine header (see `stamp_line`) naming how many preamble lines a reader must
skip and the dialect in use, so a program needs no configuration and no guessing. It is a comment line like the
attribution lines beside it, and it is written as ONE quoted field, so it lands in column A of a spreadsheet and
never disturbs the table. A bare `sep=;` line would have been the other way to tell Excel, but Excel then ignores
the UTF-8 byte-order mark and every accented name in the file turns to mojibake; the header line carries the same
fact without that cost.

Original to LUC Analytics.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass

# The tag the machine header opens with (in the old space-separated shape it is the first two tokens): a reader
# looks for this to know it is holding a LUC Analytics CSV.
STAMP_TAG = "# luc-analytics-csv"
STAMP_VERSION = "1"

# The byte-order mark every export starts with, so Excel reads the file as UTF-8 rather than as the machine's
# legacy code page.
BOM = "\ufeff"

_FORMULA_RE = re.compile(r"^[=+\-@\t\r]")


@dataclass(frozen=True)
class CsvDialect:
    """One CSV dialect: the separator and the decimal mark, which always move together."""

    name: str
    delimiter: str
    decimal: str

    def number(self, text: str) -> str:
        """A number as this dialect writes it: the `.` decimal mark swapped for the dialect's."""
        return text if self.decimal == "." else text.replace(".", self.decimal)


COMMA = CsvDialect("comma", ",", ".")
SEMICOLON = CsvDialect("semicolon", ";", ",")
DIALECTS: dict[str, CsvDialect] = {d.name: d for d in (COMMA, SEMICOLON)}

# The request token (`?csv_format=`) of each dialect is its name; a request that omits it gets `comma`.
DEFAULT = COMMA


def parse_dialect(token: str | None) -> CsvDialect:
    """The dialect a `csv_format` token names. Absent (or empty) means `comma`, the format every earlier release
    wrote, so the CLI, scripts and tests that name nothing are unchanged. An unknown token raises ValueError: a
    silent fallback would write a file that contradicts the format the caller asked for."""
    if token is None or token == "":
        return DEFAULT
    dialect = DIALECTS.get(token)
    if dialect is None:
        # The rejected value is NOT echoed: it reaches this line from a query string or a shell, so it is untrusted
        # text, and the caller already knows what it sent. The message names only this module's own vocabulary.
        raise ValueError(f"unknown csv_format (expected one of: {', '.join(sorted(DIALECTS))})")
    return dialect


def _num_to_str(v: float) -> str:
    """JS Number→String parity: integer-valued floats drop '.0'; else shortest repr."""
    if v == int(v):
        return str(int(v))
    return repr(v)


def _needs_quote(text: str, delimiter: str) -> bool:
    return '"' in text or delimiter in text or "\r" in text or "\n" in text


def csv_cell(value, dialect: CsvDialect = DEFAULT) -> str:
    """RFC-4180 escaping + formula-injection guard. Mirrors csv.ts::csvCell.
    None→''; non-finite number→''; bool→'true'/'false'; numbers raw (no grouping, the dialect's decimal mark)."""
    if value is None:
        return ""
    if isinstance(value, bool):                 # MUST precede the int/float check
        s = "true" if value else "false"
    elif isinstance(value, (int, float)):
        if not math.isfinite(value):
            return ""
        s = dialect.number(_num_to_str(float(value)))
    else:
        s = str(value)
        if _FORMULA_RE.match(s):                # guard STRING cells only
            s = "'" + s
    if _needs_quote(s, dialect.delimiter):
        return '"' + s.replace('"', '""') + '"'
    return s


def comment_cell(text: str) -> str:
    """A comment (preamble) line as ONE quoted field, ALWAYS — the dialect's separator never enters into it.

    A citation carries commas and a semicolon dialect's data rows carry semicolons, so a bare comment line splits into
    many cells above the table in a reader whose separator appears in the text. Quoting every line, including the ones
    that hold no separator today, is what lets a reader rely on the rule: every line above the column header is one
    field, in either dialect and even in a reader that guessed the WRONG separator. RFC-4180 escaping, so an embedded
    quote survives.
    """
    return '"' + str(text).replace('"', '""') + '"'


def to_csv(rows: list[list], dialect: CsvDialect = DEFAULT) -> str:
    """Join a matrix of cells; CRLF row terminator, no trailing CRLF. Mirrors toCsv()."""
    return "\r\n".join(dialect.delimiter.join(csv_cell(c, dialect) for c in row) for row in rows)


# The separator between the tag and each `key=value` pair, and between the pairs. A pipe is not a CSV separator
# in either dialect, so it is unambiguous; a value that IS a separator (`delimiter`, `decimal`) is single-quoted
# so the line reads as a sentence in a spreadsheet cell instead of as a run of punctuation.
STAMP_SEP = " | "


def _bare_value(value: str) -> str:
    """A header value without its presentation quotes (`','` -> `,`), so the old and the new shape parse alike."""
    value = value.strip()
    if len(value) >= 2 and value[0] == "'" and value[-1] == "'":
        return value[1:-1]
    return value


def stamp_line(dialect: CsvDialect, *, preamble: int, lang: str) -> str:
    """The machine header: the FIRST line of every export, as one unquoted comment line (`comment_cell` quotes it).

    `preamble` is the number of leading lines a reader must skip to reach the column header — the header line itself
    included. So `skiprows=preamble` in pandas, or `next(reader)` that many times, lands exactly on the header.
    The tag and each `key=value` pair are separated by ` | `, and the two values that are themselves punctuation
    (`delimiter`, `decimal`) are single-quoted, so a person reading the file sees the keys and values as words:

        # luc-analytics-csv | format=1 | preamble=19 | delimiter=',' | decimal='.' | lang=pt

    It parses without knowing the dialect: strip the surrounding CSV quotes, split on ` | `, read the pairs.
    """
    return (
        f"{STAMP_TAG}{STAMP_SEP}format={STAMP_VERSION}{STAMP_SEP}preamble={int(preamble)}"
        f"{STAMP_SEP}delimiter='{dialect.delimiter}'{STAMP_SEP}decimal='{dialect.decimal}'"
        f"{STAMP_SEP}lang={lang}"
    )


def parse_stamp(first_line: str) -> dict[str, str]:
    """Read a machine header back from the first line of an export (quoted or bare). Raises ValueError when the line
    is not one, so a reader never guesses a dialect from a file that does not declare one.

    Accepts both shapes: the current ` | key=value` form and the space-separated form every earlier release wrote,
    so a file exported before this change still imports. Values are returned bare (a `'|'` or `';'` delimiter comes
    back as `|` or `;`).
    """
    text = first_line.lstrip(BOM).rstrip("\r\n").strip()
    if len(text) >= 2 and text.startswith('"') and text.endswith('"'):
        text = text[1:-1].replace('""', '"')
    if STAMP_SEP in text:
        # Split on the separator ALONE: a quoted delimiter value such as `'|'` must not split the line.
        parts = text.split(STAMP_SEP)
        if parts[0] != STAMP_TAG:
            raise ValueError(f"not a {STAMP_TAG!r} machine header: {first_line!r}")
        tokens = parts[1:]
    else:
        tokens = text.split()
        if len(tokens) < 2 or f"{tokens[0]} {tokens[1]}" != STAMP_TAG:
            raise ValueError(f"not a {STAMP_TAG!r} machine header: {first_line!r}")
        tokens = tokens[2:]
    fields: dict[str, str] = {}
    for token in tokens:
        key, sep, value = token.partition("=")
        if not sep or not key:
            raise ValueError(f"malformed machine header token {token!r}")
        fields[key] = _bare_value(value)
    for required in ("format", "preamble", "delimiter", "decimal"):
        if required not in fields:
            raise ValueError(f"machine header is missing {required!r}")
    return fields


def read_export(path_or_file) -> tuple[dict[str, str], list[list[str]]]:
    """Read an export the way a program does: the machine header, then the table from `preamble` lines in.

    The one reader the docs' "Reading this file in code" section and its test share, so the documented snippet and
    the shipped file can never drift. Accepts a path or an open binary/text file object.
    """
    import csv
    import io
    import os

    if hasattr(path_or_file, "read"):
        raw = path_or_file.read()
        text = raw.decode("utf-8-sig") if isinstance(raw, bytes) else str(raw).lstrip(BOM)
    else:
        with open(os.fspath(path_or_file), encoding="utf-8-sig", newline="") as fh:
            text = fh.read()
    first, _, rest = text.partition("\n")
    fields = parse_stamp(first)
    rows = list(csv.reader(io.StringIO(rest), delimiter=fields["delimiter"]))
    return fields, rows[int(fields["preamble"]) - 1:]
