<!-- SPDX-License-Identifier: Apache-2.0 -->

# Running LUC Analytics on a Mac with Docker Desktop

> Status: the commands below were checked on Linux (bash) against the release files; a walk-through on a Mac
> is pending.

This page lists only what differs from [windows-docker.md](windows-docker.md) on a Mac. No separate Mac
image exists: Docker Desktop for Mac runs the same Linux images. A Mac with an Apple chip (M1 or later) uses
the `arm64` build; an Intel Mac uses the `amd64` build. The step-by-step user guide is
[user-guide/01-install-and-start.md](user-guide/01-install-and-start.md), section "Install on a Mac".

You need a Mac that the current Docker Desktop for Mac supports, at least 8 GB of RAM, and free disk space
as on Windows. Run every command in the Terminal app; the `docker` commands are the same as in PowerShell.

## 1. Install Docker Desktop for Mac

1. Find the chip: Apple menu > **About This Mac**. **Chip** `Apple M...` means arm64; **Processor** `Intel`
   means amd64.
2. Download Docker Desktop for Mac from docker.com (the Apple-chip or the Intel-chip download), open
   `Docker.dmg`, and move **Docker** into **Applications**. Start it and wait for **Engine running**.
3. Check that Docker answers:

   ```bash
   docker version
   ```

## 2. Check and load the image file

`scripts/install-luca.sh` is the Mac and Linux form of `install-luca.ps1` (see the top of
[windows-docker.md](windows-docker.md)), with the same behavior and the options `--base-url` (or
`LUCA_BASE_URL`), `--image-file`, `--port`, `--force`, `--rollback` and `--prune-old`. It runs in the bash that ships with
macOS (3.2), reads the chip with `sysctl` so a Terminal under Rosetta still gets the `arm64` build, and does
this section, the start and the upgrade for you:

```bash
cd ~/Downloads && bash install-luca.sh
```

By hand:

The file names are the same as on Windows (`luc-analytics-beta-<commit>-<build>.tar.gz` and its `.sha256`
file). These commands find the newest file for your Mac's chip in **Downloads**, check it, load it and tag it, with
nothing to type in. Keep one Terminal window for all of them: `$f` holds the file name.

The first command picks the build from the chip (`uname -m`: `arm64`, or `x86_64` for amd64):

```bash
cd ~/Downloads && a=$(uname -m | sed s/x86_64/amd64/) && f=$(ls -t luc-analytics-beta-*-$a.tar.gz | head -1) && echo $f
```

Then:

```bash
shasum -a 256 -c "$f.sha256"
docker load -i "$f"
docker tag "luc-analytics:$(echo $f | sed -E 's/^luc-analytics-(beta-[0-9a-f]+)-.*$/\1/')" luc-analytics
docker image inspect luc-analytics --format "{{.Architecture}}"
```

`shasum` must print `OK`; do not use the file if it prints `FAILED`. The last command prints `arm64` or
`amd64` and must match your Mac. If `ls` finds no `.tar.gz` file but a `.tar` file, Safari unpacked the
download: turn off **Open "safe" files after downloading** in Safari's settings and download it again.

## 3. Everything else

Sections 3 to 13 of [windows-docker.md](windows-docker.md) apply as written, typed in Terminal: start, open
with the access key, stop and start, the backup (`"${PWD}:/backup"` works in the Mac shell too), upgrade
and uninstall. The differences:

- **Memory.** Docker Desktop for Mac sets Docker's memory itself: **Settings > Resources**, then
  **Apply & restart**. Give it 5 GB or more (5 to 6 GB on an 8 GB Mac). There is no `.wslconfig` and no
  `wsl --shutdown`; to restart the engine, quit Docker Desktop and start it again.
- **Start at login.** Turn on Docker Desktop's start-at-login setting, then `docker update --restart
  unless-stopped luc-analytics` as on Windows.
- **Removing Docker Desktop.** Use the uninstall procedure in the Docker Desktop documentation.
