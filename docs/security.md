<!-- SPDX-License-Identifier: Apache-2.0 -->

# Security: access, credentials and image hygiene

LUC Analytics is offered as is. Report suspected vulnerabilities privately: use GitHub private
vulnerability reporting on [github.com/OrchestratedCommons/luca](https://github.com/OrchestratedCommons/luca),
or send an e-mail to [info@orchestratedcommons.org](mailto:info@orchestratedcommons.org).

## Who can reach the app

There are no user accounts. The server listens on `127.0.0.1` by default. Listening on any other
address needs an access key (`app/api/access.py`):

- `luc-analytics serve --host 0.0.0.0` refuses to start without a key unless it can generate one: with
  no `LUC_ANALYTICS_ACCESS_KEY` (environment or Docker secret), it writes a random key to
  `<state dir>/access-key` (mode 0600) and prints the link `http://localhost:<port>/?access_key=<key>` once.
- The container always listens on `0.0.0.0` inside the container, so it always uses a key. Publish the
  port on the host's loopback (`-p 127.0.0.1:8000:8000`) unless other machines must reach it.
- With a key in force, every request except `GET /api/health` needs it: the `luc_access` cookie (set
  when a browser opens any page with `?access_key=<key>`; HttpOnly, SameSite=Strict), the
  `X-LUC-Access-Key` header, or `Authorization: Bearer <key>`.
- No key is shipped. Each install generates its own on first start (in the container: `/data/state/access-key`,
  inside the data volume). `LUC_ANALYTICS_ACCESS_KEY` takes precedence over the key file. To rotate a generated
  key, stop the server, delete the key file and start it again (a new link is printed).
- The key check fails closed. If the key file is deleted (or emptied) while the server runs, the server does not
  open up: every request except `GET /api/health` is refused with 503 until the server is restarted, which
  generates a new key and prints a new link.
- The key is a shared secret, not a user identity. Anyone who has it can use and change the app.
  Put a reverse proxy with real authentication in front if you need per-user access.

- A request that arrives on a network address while no key is in force is refused (503), however the app was
  started (also a bare `uvicorn app.api.main:app --host 0.0.0.0`).
- The cookie is `Secure` when the request came over https (directly or through a proxy that sets
  `X-Forwarded-Proto: https`).

## What a network-bound server limits

- **Folders.** On a server bound to a network address, every folder a request names (a downloaded or typed dataset
  location, a folder to adopt or select as a version) must lie under `datasets.download_roots` or
  `datasets.browse_roots`; any other folder is refused with the one code `folder_not_allowed`, decided before the
  disk is touched, so the answer never reveals whether a path exists. A local (loopback) launch is not limited.
- **Uploads.** `ingest.upload_enabled` is off in `config.example.yaml`, because an upload writes to the machine; the
  container seeds it on, because the container always requires a key. An upload whose declared size exceeds
  `ingest.max_upload_bytes` is refused before its body is read (`413 FILE_TOO_LARGE`); a body without a declared
  size is cut off at the cap while streaming, and a partial temporary file is always deleted. A zip may hold at most
  256 members, and no member may be written outside its extraction folder.
- **Remote files.** A download whose remote object key would escape its target folder (`..`, absolute keys) fails
  with `unsafe_remote_key`.

## Logs, headers and the health route

- The access key is redacted from access-log lines (`access_key=[redacted]`); `httpx` and `httpcore` log at
  WARNING so a provider key in a request URL never reaches the log. App log lines carry the request id.
- Every response carries `X-Request-ID`, `X-Content-Type-Options: nosniff`, `Referrer-Policy:
  strict-origin-when-cross-origin`, `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`
  (`app/api/middleware.py`).
- `GET /api/health` answers without the key, so it reports only closed tokens (`db`: `ok`, `db_missing`,
  `db_busy`, `db_unavailable`; one boolean per background worker) and never exception text; the cause is logged.

## Where credentials come from

Every credential (the shared AWS credential for all S3 dataset sources, Planet, Google Maps,
Copernicus CDSE) resolves through one chain; the first tier that has it wins, and
**Settings > Credentials** names the tier:

| Tier | How to supply it |
|---|---|
| Environment | `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` (+ `AWS_SESSION_TOKEN`); `PLANET_API_KEY` (`user:key`); `GOOGLE_MAPS_API_KEY`; `CDSE_INSTANCE_ID` |
| Docker secret | a file of the same name under `security.docker_secrets_dir` (default `/run/secrets`) |
| OS credential store | Windows Credential Manager targets named by `security.credential_manager_pairs` and `security.credential_manager_names`. Reachable only when the app runs on Windows (natively or in WSL); never inside the Docker image, where this tier always reports `unavailable` (`no_powershell`). |
| Encrypted store | saved on the Settings page as `<secret_store_dir>/<name>.enc.json` (Fernet); deletable on the Settings page |

Secrets are never returned by the API, rendered by the page, or logged.

## The encrypted store's master key

Order (`app/core/secretstore.py`, `_master_key`): `LUC_ANALYTICS_SECRET_KEY` (environment), the Docker
secret of that name, a legacy key file (`security.secret_key_file`, read only), a key file the app generated
earlier in the state directory (`secret.key`), then a key the app saved earlier in the OS credential store.
When none exists, the first save creates one in the OS credential store if it is reachable, otherwise a
key file in the state directory (`security.state_dir`, else `LUC_ANALYTICS_STATE_DIR`, else the per-user
state directory; the image uses `/data/state`). Settings warns when that key file sits beside the data.
To make a key yourself:
`python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`.

Docker Compose example (nothing secret in the image or in the compose file):

```yaml
services:
  app:
    image: luc-analytics:<tag>
    ports: ["127.0.0.1:8000:8000"]
    volumes: ["luc-analytics-data:/data"]
    secrets: [LUC_ANALYTICS_SECRET_KEY, LUC_ANALYTICS_ACCESS_KEY, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY]
secrets:
  LUC_ANALYTICS_SECRET_KEY: { file: ./secrets/master.key }       # kept outside the repository
  LUC_ANALYTICS_ACCESS_KEY: { file: ./secrets/access.key }
  AWS_ACCESS_KEY_ID: { file: ./secrets/aws_access_key_id }
  AWS_SECRET_ACCESS_KEY: { file: ./secrets/aws_secret_access_key }
volumes:
  luc-analytics-data: {}
```

## Image hygiene

`scripts/image-hygiene.sh <image>` exports an image (it never runs it) and fails by name on forbidden
paths (secret store, `*.enc.json`, `*.key`, `.env*`, `source_config.json`, `runtime-overlay*.yaml`, a local
`config.yaml`, AWS or SSH credential files), on credential-shaped content in the application, data,
home and etc trees, and on the same content in the image's environment, labels and history. Exit 0
pass, 1 fail, 2 could not look. `.dockerignore` is an allowlist, so a new file at the repository root
cannot reach the image by accident.

## Secret scanning of the repository

`.gitleaks.toml` configures gitleaks. `scripts/setup-hooks.sh` arms a pre-push hook that scans the
pushed commits; `.github/workflows/secret-scan.yml` scans pull requests and pushes to main. Tests never
contain real or real-looking keys: they build fake keys at run time (`tests/fakekeys.py`,
`web/src/test/fakeKeys.js`).
