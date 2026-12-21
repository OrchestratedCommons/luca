# syntax=docker/dockerfile:1
# SPDX-License-Identifier: Apache-2.0
#
# LUC Analytics container image: build with `docker build -t luc-analytics:<tag> .`

# The base images below are floating tags. For a release build, pin them by digest (FROM image:tag@sha256:...),
# looked up with `docker buildx imagetools inspect <image:tag>`; the digests are not recorded here.

# ---- Stage 1: build the React SPA ----
# The SPA is platform-independent static JS/CSS, so it is built once on the build host's platform (this also avoids
# the esbuild crash under qemu emulation when a multi-arch build runs on a foreign-arch host).
FROM --platform=$BUILDPLATFORM node:24-slim AS web
WORKDIR /web
# Copy only what npm needs first, for layer caching.
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
# `npm run build` type-checks web/src, whose test files import these repo-level files by relative path
# (../../../tests/...), so they are copied to the same place relative to /web. Stage 1 only: the runtime stage
# copies just the built dist/. tests/repo/test_dockerfile_web_imports.py keeps this list complete.
COPY tests/fixtures/vizgrid_wire_v1.json /tests/fixtures/vizgrid_wire_v1.json
COPY tests/fixtures/vizgrid_wire_year_v1.json /tests/fixtures/vizgrid_wire_year_v1.json
COPY tests/e2e/vizgridWire.mjs /tests/e2e/vizgridWire.mjs
RUN npm run build

# ---- Stage 2: python runtime ----
FROM python:3.12-slim AS runtime
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    LUC_ANALYTICS_CONFIG=/data/config.yaml \
    LUC_ANALYTICS_STATE_DIR=/data/state
# No credential or key is ever baked into this image. Supply the secret-store master key as
# LUC_ANALYTICS_SECRET_KEY and the access key as LUC_ANALYTICS_ACCESS_KEY (environment or Docker secrets
# /run/secrets/<NAME>), and dataset credentials the same way (e.g. AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY).
# Without them the app generates a master key and an access key under the /data volume.

WORKDIR /app

# The GDAL bundled in the rasterio wheel links the system libexpat at runtime.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libexpat1 \
 && rm -rf /var/lib/apt/lists/*

# Install Python deps from the pinned, hashed runtime lock FIRST (best layer caching). pip switches to
# hash-checking mode on its own because every pin carries a hash; the test tooling is in requirements-test.lock,
# which the image does not install.
COPY requirements.lock pyproject.toml README.md LICENSE NOTICE DATA-ATTRIBUTION.md THIRD-PARTY-NOTICES.md ./
RUN pip install --no-cache-dir -r requirements.lock

# App source + default config + built SPA from stage 1.
COPY app/ ./app/
COPY config.example.yaml ./
# The user guide (all five languages), which the app shows from its "?" menu (GET /api/help/guide/{page}).
COPY docs/user-guide/ ./docs/user-guide/
COPY --from=web /web/dist ./web/dist

# Register the `luc-analytics` console script without re-resolving deps.
RUN pip install --no-cache-dir --no-deps -e .

COPY entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

# Non-root: uid 10001; own /app and pre-create /data (and /data/datasets, the download folder the seeded config
# allows) so a fresh named volume is writable by the runtime user.
RUN useradd -m -u 10001 appuser \
 && mkdir -p /data /data/datasets \
 && chown -R appuser:appuser /app /data
USER appuser

VOLUME ["/data"]
EXPOSE 8000

# Liveness: GET /api/health on the listen port. That route is exempt from the access key and answers 200 whenever the
# process serves (its body says "ok" or "degraded" and names what is degraded). It reads no dataset store, so a probe
# every 30 s costs nothing and needs no credential. (Python is used because the image has no curl.)
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD ["python", "-c", "import os,sys,urllib.request as u; h=os.environ.get('LUC_ANALYTICS_BIND_HOST') or '127.0.0.1'; h='127.0.0.1' if h in ('0.0.0.0','::') else h; h='['+h+']' if ':' in h else h; sys.exit(0 if u.urlopen('http://%s:%s/api/health' % (h, os.environ.get('PORT') or '8000'), timeout=5).status == 200 else 1)"]

# The commit the image was built from, shown in About ("?" menu). docs/release.md passes it; a build without the
# argument reports "unknown". Set last so a new commit does not rebuild the layers above.
ARG BUILD_COMMIT=unknown
ENV LUC_ANALYTICS_BUILD_COMMIT=${BUILD_COMMIT}

ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["serve"]
