# SPDX-License-Identifier: Apache-2.0

"""Zipped shapefile extraction: path-escaping members are skipped, the member count is capped, and the
temporary extraction folder never outlives a failed read."""

import glob
import os
import tempfile
import zipfile

import numpy as np
import pyogrio
import pytest
from shapely.geometry import Polygon

from app.ingest import reader
from app.ingest.contract_types import FileTooLargeError


@pytest.fixture
def scratch(tmp_path, monkeypatch):
    """A private temp folder, so leftovers of this test are countable."""
    folder = tmp_path / "tmp"
    folder.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(folder))
    return folder


def _shapefile(folder) -> list[str]:
    path = str(folder / "plots.shp")
    pyogrio.raw.write(
        path,
        geometry=np.array([Polygon([(0, 0), (0, 1), (1, 1), (1, 0), (0, 0)]).wkb], dtype=object),
        field_data=[np.array(["Plot A"], dtype=object)],
        fields=["Location_Name"],
        driver="ESRI Shapefile",
        geometry_type="Polygon",
        crs="EPSG:4326",
    )
    return sorted(glob.glob(str(folder / "plots.*")))


def _leftover_dirs(folder):
    return glob.glob(os.path.join(str(folder), "luc_shp_*"))


def test_zip_slip_member_is_not_written_outside_the_extraction_folder(tmp_path, scratch):
    src = tmp_path / "src"
    src.mkdir()
    archive = tmp_path / "upload.zip"
    with zipfile.ZipFile(archive, "w") as z:
        for f in _shapefile(src):
            z.write(f, arcname=os.path.basename(f))
        z.writestr("../escaped.txt", "outside")
        z.writestr("nested/../../escaped2.txt", "outside")

    feats = reader.read_features(str(archive))

    assert [f.name for f in feats] == ["Plot A"]
    assert not (tmp_path / "escaped.txt").exists()
    assert not (scratch / "escaped.txt").exists()
    assert not (scratch / "escaped2.txt").exists()
    assert _leftover_dirs(scratch) == []


def test_corrupt_zip_leaves_no_extraction_folder(tmp_path, scratch):
    archive = tmp_path / "broken.zip"
    archive.write_bytes(b"PK\x03\x04 not really a zip")
    with pytest.raises(zipfile.BadZipFile):
        reader.read_features(str(archive))
    assert _leftover_dirs(scratch) == []


def test_zip_without_a_shapefile_leaves_no_extraction_folder(tmp_path, scratch):
    archive = tmp_path / "empty.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("readme.txt", "no shapefile here")
    with pytest.raises(FileNotFoundError):
        reader.read_features(str(archive))
    assert _leftover_dirs(scratch) == []


def test_member_count_is_capped(tmp_path, scratch):
    archive = tmp_path / "many.zip"
    with zipfile.ZipFile(archive, "w") as z:
        for i in range(reader.MAX_ZIP_MEMBERS + 1):
            z.writestr(f"f{i}.txt", "")
    with pytest.raises(FileTooLargeError) as exc:
        reader.read_features(str(archive))
    assert exc.value.detail == {"members": reader.MAX_ZIP_MEMBERS + 1, "cap": reader.MAX_ZIP_MEMBERS}
    assert _leftover_dirs(scratch) == []
