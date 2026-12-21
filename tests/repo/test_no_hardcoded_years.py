# SPDX-License-Identifier: Apache-2.0
import re, pathlib, pytest
pytestmark = pytest.mark.register

ROOT = pathlib.Path(__file__).resolve().parents[2]
SWEPT = [
    "app/api/routers/lists.py", "app/results/queries.py",
    "app/results/schema.py", "app/results/seed.py",
]
# a run of >=3 consecutive year literals, or range(20xx, 20xx), is a hardcoded display list
PATTERN = re.compile(r"20\d\d\s*,\s*20\d\d\s*,\s*20\d\d|range\(\s*20\d\d\s*,\s*20\d\d\s*\)")

def test_no_hardcoded_year_lists_in_swept_files():
    offenders = []
    for rel in SWEPT:
        text = (ROOT / rel).read_text()
        for m in PATTERN.finditer(text):
            offenders.append(f"{rel}: {m.group(0)}")
    assert not offenders, f"Hardcoded loss-year lists remain: {offenders}"
