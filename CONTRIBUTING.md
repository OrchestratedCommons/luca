<!-- SPDX-License-Identifier: Apache-2.0 -->

# Contributing

LUC Analytics is a beta sample app. It is offered as is and maintained on a best-effort basis.

## Pull requests are proposals

Work on the public repository at
[github.com/OrchestratedCommons/luca](https://github.com/OrchestratedCommons/luca). Pull requests there are
proposals. They are never merged there. The project imports an accepted change into its development
repository, runs the normal checks, and ships the change in a later release. The contributor receives credit
for the change.

## Change categories

The category of a change decides who reviews it. The rules below are for public contributors. Trusted
contributors (WRI or a partner) follow the separate intake design in the development repository.

| Change | Who decides |
| --- | --- |
| Translations, documentation typos, new language files | Checks and an advisory AI review, then owner approval |
| UI and features | Owner review |
| Methods and numbers, dataset manifests, citations, NOTICE, independence wording | Owner review and a check against WRI's published scripts |
| Supply chain: dependencies, Dockerfile, install scripts, CI workflows, checksum files | Not accepted from public contributors; the owner reimplements good ideas |

## Developer Certificate of Origin

Every commit needs a `Signed-off-by` line. Use `git commit -s` to add it. The line certifies the
[Developer Certificate of Origin 1.1](https://developercertificate.org/).

## Run the tests

The suites and their commands are in [docs/testing.md](docs/testing.md). The two main commands are:

```bash
python -m pytest --ignore=tests/smoke -q
```

```bash
cd web
npm ci
npm test
npm run build
```

## Report a security problem

Do not open a public issue for a security problem. Follow [SECURITY.md](SECURITY.md).
