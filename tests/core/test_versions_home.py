# SPDX-License-Identifier: Apache-2.0
"""The version home join (`versions.version_home`), over a synthetic fixture.

Pure: rows, copies and Lists are built here (synthetic rows only, "List A".."List K", no places)."""
from __future__ import annotations

import json
import random

from app.core.cache_identity import identity_for
from app.core.versions import version_home
from app.results.vintage import recorded_version

GIB = 1024 ** 3
LOC = {"v2025": "s3://b/tcl/v2025", "v2024": "s3://b/tcl/v2024", "v2026": "s3://b/tcl/v2026"}
ST1 = identity_for("s3", LOC["v2025"], "h1")
ST3 = identity_for("s3", LOC["v2025"], None)
ST4 = identity_for("s3", LOC["v2024"], None)
ST2 = "aaaabbbbccccdddd"
D0_PATH = "/tmp/dl/tcl_v2024"
D0_ID = identity_for("local", D0_PATH)


def _up(vid, loc, h, upd, copied):
    return {"version_id": vid, "origin": "upstream", "upstream_location": loc, "hash": h, "updatetime": upd,
            "copied_at": copied, "local_path": None, "local_fingerprint": None}


U1 = _up("U1", LOC["v2025"], "h1", "2025-03-01T00:00:00Z", "2026-10-12T08:00:00Z")
U0 = _up("U0", LOC["v2024"], "h0", "2024-03-01T00:00:00Z", "2026-08-01T08:00:00Z")
D0 = {"version_id": "D0", "origin": "downloaded", "upstream_location": None, "hash": "h0",
      "updatetime": "2024-03-01T00:00:00Z", "copied_at": "2026-08-02T08:00:00Z", "local_path": D0_PATH,
      "local_fingerprint": None}


def _shared(identity, first_cached=None, cfg_key="tcl_year"):
    return {"id": f"shared:{cfg_key}:{identity}", "kind": "shared", "identity": identity, "first_cached": first_cached,
            "path": f"/z/{cfg_key}/{identity}"}


def _edition(row, cfg_key="tcl_year"):
    return {"id": f"edition:{cfg_key}:{row['version_id']}", "kind": "download", "identity": identity_for("local", row["local_path"]),
            "first_cached": row.get("copied_at"), "path": row["local_path"]}


def _rec(cfg_key="tcl_year", *, vid=None, h=None, ident=None, upd=None, copied=None):
    entry = {"source_identity": ident, "version_id": vid, "upstream_hash": h, "upstream_updatetime": upd,
             "version_copied_at": copied}
    return json.dumps({cfg_key: {k: v for k, v in entry.items() if v is not None}})


def _lists(spec, cfg_key="tcl_year"):
    return [(lid, f"List {lid}", recorded_version(dv, cfg_key)) for lid, dv in spec.items()]


def fixture_v():
    """(rows, entries, lists spec) of `tcl_year` in the fixture."""
    rows = [U1, U0, D0]
    entries = [_shared(ST1, "2026-10-12T09:00:00Z"), _edition(D0)]
    spec = {
        "A": _rec(vid="U1", h="h1", ident=ST1),
        "B": _rec(vid="D0", h="h0", ident=D0_ID),
        "C": json.dumps({"other": {}}),
        "D": _rec(vid="ver-gone", h="hX", ident="abcdefabcdefabcd", upd="2023-03-01T00:00:00Z"),
        "E": _rec(vid="ver-gone2", h="h0", ident="1111222233334444"),
    }
    return rows, entries, spec


SNAP_U1 = {"location": LOC["v2025"], "hash": "h1"}
READ_AT = "2026-10-12T08:00:00Z"


def home(rows, entries, spec, *, selected=None, snap=SNAP_U1, current_identity=None, cfg_key="tcl_year"):
    return version_home(cfg_key, rows, entries, _lists(spec, cfg_key), selected, current_identity, snap, READ_AT)


def by_key(h):
    return {v["key"]: v for v in h["versions"]}


def ids(refs):
    return [r["list_id"] for r in refs]


def test_fixture_v_tcl_year():
    rows, entries, spec = fixture_v()
    h = home(rows, entries, spec, selected=U1)
    assert [v["key"] for v in h["versions"]] == ["content:h1", "content:h0", "content:hX"]
    v1, v0, vx = h["versions"]
    assert (v1["date"], v1["current"], v1["wri"]) == ("2025-03-01T00:00:00Z", True, {"latest": True, "listed_at": READ_AT})
    assert ids(v1["lists"]) == ["A"] and v1["copies"] == [f"shared:tcl_year:{ST1}"]
    assert v0["date"] == "2024-03-01T00:00:00Z" and v0["current"] is False
    assert v0["wri"] == {"latest": False, "listed_at": "2026-08-01T08:00:00Z"}
    assert ids(v0["lists"]) == ["B", "E"] and v0["copies"] == ["edition:tcl_year:D0"]
    assert (vx["date"], vx["date_kind"], vx["wri"]) == ("2023-03-01T00:00:00Z", "manifest_updatetime", None)
    assert ids(vx["lists"]) == ["D"] and vx["copies"] == []
    assert ids(h["lists_unrecorded"]) == ["C"]
    assert ids(h["users"][f"shared:tcl_year:{ST1}"]) == ["A"]
    assert ids(h["users"]["edition:tcl_year:D0"]) == ["B"]


def _variant_sets():
    rows, entries, spec = fixture_v()
    yield rows, entries, spec
    u2 = _up("U2", LOC["v2026"], "h2", "2026-03-01T00:00:00Z", "2026-10-13T08:00:00Z")
    yield rows + [u2], entries + [_shared(ST3, "2026-10-13T00:00:00Z")], {**spec, "F": _rec(vid="U1", h="h1", ident=ST3)}
    u0b = _up("U0b", LOC["v2024"], "h0b", "2024-06-01T00:00:00Z", "2026-08-05T08:00:00Z")
    yield (rows + [u0b], entries + [_shared(ST4)],
           {**spec, "G": _rec(vid="U0", h="h0", ident=ST4), "H": _rec(vid="U0b", h="h0b", ident=ST4)})
    yield rows, entries, {**spec, "J": _rec(vid="ver-gone3", h="hY", ident=D0_ID)}


def _seeded_variant(seed):
    rng = random.Random(seed)
    rows, entries, spec = fixture_v()
    for i in range(12):
        kind = rng.choice(["vid", "hash", "ident", "none", "gone"])
        ident = rng.choice([ST1, ST3, D0_ID, ST2, f"{i:016x}"])
        spec[f"R{i}"] = {"vid": lambda: _rec(vid=rng.choice(["U1", "U0", "D0"]), ident=ident),
                         "hash": lambda: _rec(h=rng.choice(["h1", "h0", "hZ"]), ident=ident),
                         "ident": lambda: _rec(ident=ident), "none": lambda: json.dumps({}),
                         "gone": lambda: _rec(vid="nope", h="hQ", ident=ident)}[kind]()
    entries = entries + [_shared(ST3), _shared(ST2)]
    return rows, entries, spec


def test_each_list_once_per_dataset():
    cases = list(_variant_sets()) + [_seeded_variant(s) for s in (1, 2, 3, 4, 5)]
    for rows, entries, spec in cases:
        h = home(rows, entries, spec, selected=U1)
        placed = [lid for v in h["versions"] for lid in ids(v["lists"])] + ids(h["lists_unrecorded"])
        assert sorted(placed) == sorted(spec), (sorted(placed), sorted(spec))


def test_store_without_registry_row():
    spec = {"A": _rec("int_dist", ident=ST2)}
    h = home([], [_shared(ST2, "2026-10-02T12:00:00Z", "int_dist")], spec, snap=None, cfg_key="int_dist")
    (v,) = h["versions"]
    assert v["key"] == f"store:{ST2}" and ids(v["lists"]) == ["A"]
    assert (v["date"], v["date_kind"]) == ("2026-10-02T12:00:00Z", "first_cached")


def test_unmatched_record_creates_its_version():
    rows, entries, spec = fixture_v()
    h = home(rows, entries, {**spec, "K": _rec(ident="5555666677778888", upd="2022-03-01T00:00:00Z")}, selected=U1)
    v = by_key(h)["content:hX"]
    assert ids(v["lists"]) == ["D"]
    k = by_key(h)["identity:5555666677778888"]
    assert ids(k["lists"]) == ["K"] and (k["date"], k["date_kind"]) == ("2022-03-01T00:00:00Z", "manifest_updatetime")
    h = home(rows, entries, {**spec, "K": _rec(ident="5555666677778888")}, selected=U1)
    assert by_key(h)["identity:5555666677778888"]["date"] is None


def test_content_match_after_copy_deleted():
    rows, entries, spec = fixture_v()
    h = home([U1, U0], [entries[0]], spec, selected=U1)  # D0's row and copy are gone
    v = by_key(h)["content:h0"]
    assert ids(v["lists"]) == ["B", "E"] and v["copies"] == []


def test_hashless_store_joins_its_readers_version():
    rows, entries, spec = next(c for i, c in enumerate(_variant_sets()) if i == 1)
    h = home(rows, entries, spec, selected=U1, snap={"location": LOC["v2026"], "hash": "h2"})
    v = by_key(h)["content:h1"]
    assert v["copies"] == [f"shared:tcl_year:{ST1}", f"shared:tcl_year:{ST3}"] and ids(v["lists"]) == ["A", "F"]
    assert not [k for k in by_key(h) if k.startswith("store:")]
    assert ids(h["users"][f"shared:tcl_year:{ST3}"]) == ["F"]


def test_content_id_never_joins_by_identity():
    rows, entries, spec = list(_variant_sets())[3]
    h = home(rows, entries, spec, selected=U1)
    assert ids(by_key(h)["content:hY"]["lists"]) == ["J"]
    assert "J" not in ids(by_key(h)["content:h0"]["lists"])
    assert "J" in ids(h["users"]["edition:tcl_year:D0"])


def test_current_follows_selected_version():
    rows, entries, spec = list(_variant_sets())[1]
    snap = {"location": LOC["v2026"], "hash": "h2"}
    h = home(rows, entries, spec, selected=U1, snap=snap, current_identity=ST3)
    cur = [v["key"] for v in h["versions"] if v["current"]]
    assert cur == ["content:h1"] and h["current_listed"] is True
    v2 = by_key(h)["content:h2"]
    assert v2["wri"]["latest"] is True and v2["current"] is False


def test_store_read_by_lists_on_two_versions():
    rows, entries, spec = list(_variant_sets())[2]
    h = home(rows, entries, spec, selected=U1)
    v = by_key(h)[f"store:{ST4}"]
    assert v["lists"] == [] and v["copies"] == [f"shared:tcl_year:{ST4}"]
    assert ids(h["users"][f"shared:tcl_year:{ST4}"]) == ["G", "H"]
    assert "G" in ids(by_key(h)["content:h0"]["lists"]) and "H" in ids(by_key(h)["content:h0b"]["lists"])
