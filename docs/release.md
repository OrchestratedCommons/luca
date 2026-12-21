<!-- SPDX-License-Identifier: Apache-2.0 -->

# Releasing, upgrading and rolling back

A release is a version number, a changelog entry, a git tag and an image built from that tag. The steps below
are in the order you run them.

## 1. Bump the version

The version is stated in five places, and `tests/repo/test_version_sync.py` fails when they disagree:

| File | Spelling | Example |
|---|---|---|
| `pyproject.toml` (`[project].version`) | PEP 440 | `0.9.0b0` |
| `app/version.py` (`__version__`, shown by the API) | PEP 440, byte-equal to `pyproject.toml` | `0.9.0b0` |
| `web/package.json` and both version fields of `web/package-lock.json` | npm semver | `0.9.0-beta.0` |
| `CHANGELOG.md` (the newest `## [<version>]` heading; `## [Unreleased]` until the first public release) | PEP 440 | `0.9.0b0` |

Update the web files with npm so the lock follows (`cd web && npm version <npm version> --no-git-tag-version`,
for example `0.9.0-beta.1`), and edit the two Python files and the changelog by hand.

## 2. Write the changelog entry

Add the entry at the top of `CHANGELOG.md`: the version, the date, and what changed for someone who runs the app
(new features, changed defaults, new or renamed config keys, anything an upgrade does to `/data`). Name the
config keys and say whether each takes effect live or at restart (the markers in `config.example.yaml`).
Entries begin with the first public release: until then `CHANGELOG.md` holds only the `## [Unreleased]`
heading, and a beta's changes go in its release notes for testers.

## 3. Run the pre-release gate

CI runs only when dispatched by hand, so the gate is a manual step (see [testing.md](testing.md#ci-and-the-pre-release-gate)):

1. Dispatch `ci` (Actions > ci > Run workflow) on the release commit and wait for every blocking job to pass.
   Read the result of the non-blocking browser-lane job and of the audit steps; fix or record each failure.
2. Run `scripts/clean-container-tests.sh` on the release commit; any failure blocks the release.
3. Run the end-to-end suites against a served build of the release commit with data (`tests/e2e/run.sh`).
4. Build and verify the image (below).

## 4. Build and verify the image

```bash
docker build --build-arg BUILD_COMMIT=$(git rev-parse --short HEAD) -t luc-analytics:<version> .
./scripts/verify_image.sh luc-analytics:<version>      # size ceiling, non-root user, start-up checks
bash scripts/image-hygiene.sh luc-analytics:<version>  # no secrets in the image (see docs/security.md)
```

`verify_image.sh` needs an AWS key: step 6 makes a small billed read from WRI online.

For a release build, pin the two base images in the `Dockerfile` by digest (`FROM image:tag@sha256:...`; the
comment at the top of the `Dockerfile` says how) so the tag always rebuilds the same image.

Multi-architecture build for a registry:

```bash
docker buildx build --platform linux/amd64,linux/arm64 --build-arg BUILD_COMMIT=$(git rev-parse --short HEAD) \
  -t <registry>/luc-analytics:<version> --push .
```

`BUILD_COMMIT` is the commit that About (the app's "?" menu) shows; without it About shows `unknown`. The image also
carries the user guide (`docs/user-guide/`), which the app shows from the same menu.

The `web` stage runs on the build platform (`FROM --platform=$BUILDPLATFORM`): the SPA it produces is the same for every
target, and building it under qemu emulation crashes esbuild on a foreign-arch host.

The container runs as uid `10001`; a mounted `/data` must be writable by that uid.

## 5. Tag

```bash
git tag -a v<version> -m "LUC Analytics <version>"
git push origin v<version>
```

Build release images from the tag, never from a branch head.

## 6. Publish the image files and the install scripts

Laptops without a registry get the image as a file. Each build (`amd64`, `arm64`) has its own download folder
at `https://luca.orchestratedcommons.org/<build>/`. Per build, make the two files with the fixed names:

```bash
a=amd64                                           # then the same with a=arm64
f=luc-analytics-latest-$a.tar.gz
docker save --platform linux/$a luc-analytics:<version> | gzip > "$f"   # the image of that build (step 4)
sha256sum "$f" > "$f.sha256"                       # "<64 hex>  luc-analytics-latest-<build>.tar.gz"
```

Upload `luc-analytics-latest-<build>.tar.gz` and `luc-analytics-latest-<build>.tar.gz.sha256` into the folder of
the build, replacing the files of the previous release. There is no redeploy: the links switch within about one
minute, and `https://luca.orchestratedcommons.org/latest.json` then shows the new edition (`<build>.edition`, for example
`beta-371316a`). Check it before you announce the release:

```bash
curl -fsS https://luca.orchestratedcommons.org/latest.json
curl -fsS https://luca.orchestratedcommons.org/luca/amd64/luc-analytics-latest-amd64.tar.gz.sha256
```

The image must carry the tag `luc-analytics:<edition>` that `latest.json` shows (`docker save` of step 4 keeps
it): the scripts compare the two and refuse the file if the folder changed during a download.

The manual steps of the user guide, [windows-docker.md](windows-docker.md) and [mac-docker.md](mac-docker.md) look
for a versioned name (`luc-analytics-beta-<commit>-<build>.tar.gz` and its `.sha256`) and read the commit from it.
When you give a file to a user by hand, give it that name (copy the two files and rename them; the hash does not
change).

`scripts/install-luca.ps1` and `scripts/install-luca.sh` use these files. Their default download base is
`https://luca.orchestratedcommons.org` (one constant per script; `-BaseUrl`, `--base-url` or `LUCA_BASE_URL` override it).
They read `<base>/latest.json` first and stop with "already up to date" when the container runs that edition (by
the tag, or by the build commit in the image); otherwise they fetch
`<base>/<build>/luc-analytics-latest-<build>.tar.gz.sha256` and `.tar.gz`, check the hash, load the image and tag
it `luc-analytics:<edition>`. The scripts do not change between releases. Users get them once; the
`?` > **Downloads** dialog shows direct script links when `help.install_scripts` (or the built-in default in
`app/config_help.py`) sets them, and otherwise says the scripts are in the download folder. No public script
address is set yet.

`tests/install/run_install_tests.sh` (bash, a fake `docker` and a local HTTP server; also run by
`tests/repo/test_install_scripts.py`) and `tests/install/run_install_tests.ps1` (PowerShell 5.1 and 7) test the
scripts: first install, already up to date (nothing downloaded), `latest.json` missing or unreadable (refused),
upgrade, a failed health check rolled back, a bad checksum refused, an edition mismatch refused, `--rollback`.

## Upgrading an install

**Back up `/data` before upgrading.** On its first start a new version migrates the display database in place
(`app/results/schema.py`, `init_db`; the schema version is recorded in the database), and an older version
cannot be trusted to read a database a newer version has migrated. The backup is your rollback.

The install scripts (step 6) do this upgrade: they write the backup as `luc-analytics-data-backup-<date>.tgz` in
the current folder with the old image, keep the old container (renamed `luc-analytics-backup`) until the new one
answers `/api/health`, and otherwise put the old container and image back. That automatic roll-back restarts the
old version on the same volume, which the new version may already have migrated: if the old version then
misbehaves, restore the backup as in "Rolling back". After a good upgrade the scripts tag the old image
`luc-analytics:previous`; `--rollback` (`-Rollback`) runs it in place of the current one with the same settings and
volume (run it again to go forward). Like the automatic roll-back, it does not undo a migration. By hand:

```bash
docker stop luc-analytics
docker run --rm --user 0 --entrypoint tar -v luc-analytics-data:/data -v "$PWD":/backup luc-analytics:<old version> \
  -C /data -czf /backup/luc-analytics-data-<old version>.tgz .
docker rm luc-analytics
docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics:<new version>
docker logs luc-analytics
```

The access key, the credential store and its master key live in the volume (`/data/state`), so an upgrade keeps
them: no new access link is printed and saved credentials stay readable. Read the changelog entries between the
two versions for changed defaults; `/data/config.yaml` is seeded only when it does not exist, so an upgrade never
rewrites your config, and new keys take their defaults until you set them. Unknown keys are reported in the log
at start-up.

## Rolling back

Run the previous image on the backup taken before the upgrade, never on the migrated volume:

```bash
docker stop luc-analytics && docker rm luc-analytics
docker volume create luc-analytics-data-rollback
docker run --rm --user 0 --entrypoint tar -v luc-analytics-data-rollback:/data -v "$PWD":/backup luc-analytics:<old version> \
  -C /data -xzf /backup/luc-analytics-data-<old version>.tgz
docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data-rollback:/data luc-analytics:<old version>
```

Keep the migrated volume until the rollback is confirmed; lists created after the upgrade exist only there.
A bad release tag is not moved or deleted: release a new patch version that reverts the change.

## Optional: pre-built dataset windows (distribution manifest)

For deployments that should start with data already in place, `luc-analytics build-distribution` packs
configured dataset windows into `*.tar.zst` archives plus a `distribution.json` manifest
(`distribution.example.json` shows the shape):

```bash
luc-analytics build-distribution --config /data/config.yaml \
  --extent "<west>,<south>,<east>,<north>" --base-url "https://<your-host>/<path>" --out /data/distribution.json
```

Upload the archives and the manifest, then start containers with
`LUC_ANALYTICS_DISTRIBUTION_MANIFEST=https://<your-host>/<path>/distribution.json`; the entrypoint runs
`luc-analytics hydrate --distribution ...` before serving. `scripts/smoke_hydrate.sh` builds the image and
proves this path end to end. These archives contain extracts of WRI datasets: whoever publishes them
must follow WRI's terms and the dataset licences (see DATA-ATTRIBUTION.md).

## Changing Python dependencies

Two hashed lock files pin the Python dependencies:

- `requirements.lock`: the runtime closure of `[project].dependencies`. The image installs only this file
  (`pip install -r requirements.lock`, hash-checking mode, then `pip install --no-deps -e .`).
- `requirements-test.lock`: `-r requirements.lock` plus the test extra's packages, also hashed. CI and local test
  environments install this file, then `pip install --no-deps -e ".[test]"`.

After editing `pyproject.toml`, regenerate both with the commands in each file's header, then:

```bash
python scripts/check_lock_sync.py        # both locks cover pyproject.toml, every pin is hashed
python scripts/check_oss_notices.py      # THIRD-PARTY-NOTICES.md must list every runtime dependency
```

and update `THIRD-PARTY-NOTICES.md` for every package added to or removed from `requirements.lock`.
