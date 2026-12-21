<!-- SPDX-License-Identifier: Apache-2.0 -->

# Files copied unchanged from WRI's GNW Self-Hosted Monitoring scripts

These files are verbatim copies from World Resources Institute's public repository
<https://github.com/wri/gnw-self-hosted-monitoring>, which WRI publishes under the Apache
License 2.0 (`LICENSE` in this folder is WRI's own copy of that license). They are not modified.

| File | Upstream path | SHA-256 |
|---|---|---|
| `hash_zarr.py` | `hash_zarr.py` | `c424668fd04f1569fe70ac1d22544b4ec712f116ad59fe1225f9ebc85929838f` |
| `manifests/post2020-manifest.json` | `manifests/post2020-manifest.json` | `1de7a78ac67493a7f4449b7192e8254a812a7c02a2a721e969a4b4dd98c729d8` |
| `LICENSE` | `LICENSE` | `bef9fa357f07c5963d32e901ccba9f6037426d896e1d583bf4132f5ffdb4de6f` |

Source commit: `190b46339d502e0883edc501bc717d1274442d91` (committed 2026-10-07T03:56:08Z), read on 2026-10-16.

Current alignment with the upstream scripts: see `app/core/wri_alignment.py`.

How LUC Analytics uses them:

- `hash_zarr.py` defines the fingerprint WRI publishes for each dataset in its manifest. LUC Analytics
  computes the same fingerprint for a local copy (`app/core/zarr_fingerprint.py`) so that a copy can be
  checked against the manifest. A test (`tests/core/test_zarr_fingerprint.py`) runs this verbatim script
  and the app's function on the same synthetic store and requires the two results to be equal.
- `manifests/post2020-manifest.json` is a pinned copy of WRI's published dataset manifest. The app reads
  the live manifest from WRI's bucket by default (`datasets.upstream.manifest_uri`). You can point that
  setting at a local copy of the manifest instead, for example this file, to work without reading the
  bucket. A pinned copy goes out of date when WRI publishes new dataset versions.

Do not edit these files. To update them, copy the new versions from the upstream repository and update
the table above.
