# SPDX-License-Identifier: Apache-2.0

"""app.s3_ops — the shared S3 operation vocabulary.

Holds the token under which a read served from the shared local zarr store is recorded. The writer
(`app.core.s3meter`) and the reader (`app.results.s3cost`) both import it from here, so the two layers agree on the
token without `app.results` reaching into `app.core` (the lists-router import boundary) and without a second copy of
the string. It is deliberately dependency-free.
"""

from __future__ import annotations

# A chunk served from the shared local zarr store: a separate, UNBILLED operation (no S3 request was made).
CACHE_OP = "CACHE"
