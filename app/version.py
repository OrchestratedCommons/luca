# SPDX-License-Identifier: Apache-2.0

"""The release version of LUC Analytics (kept equal to `version` in pyproject.toml) and the build commit."""

import os
import re

__version__ = "0.9.0b0"

# The image records the commit it was built from: `docker build --build-arg BUILD_COMMIT=<short sha>` sets this
# environment variable (see the Dockerfile and docs/release.md). A source checkout or a build without the
# argument reports "unknown".
BUILD_COMMIT_ENV = "LUC_ANALYTICS_BUILD_COMMIT"
_COMMIT_RE = re.compile(r"^[0-9A-Za-z._-]{1,64}$")


def build_commit() -> str:
    """The build commit, or "unknown" when it is not set or is not a plain token."""
    value = (os.environ.get(BUILD_COMMIT_ENV) or "").strip()
    return value if _COMMIT_RE.match(value) else "unknown"
