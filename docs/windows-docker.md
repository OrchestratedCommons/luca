<!-- SPDX-License-Identifier: Apache-2.0 -->

# Running LUC Analytics on a Windows laptop with Docker Desktop

> Status: verified on Docker Engine (Linux); Windows Docker Desktop walk-through pending.

On a Mac, see [mac-docker.md](mac-docker.md) for the steps that differ.

From nothing installed to the app open in your browser, and how to keep, upgrade and remove it. Every
`docker` command below was run as written on the Linux Docker Engine; it works the same in PowerShell. The
few PowerShell-only commands are marked: they have not been tested yet.

You need a 64-bit Windows 10 or 11 laptop with an Intel or AMD processor or an ARM processor (the image
comes in two builds, `amd64` and `arm64`; see section 2), at least 8 GB of RAM, and about 3 GB of free disk
for the image and its data, plus the space for any dataset copies you download later.

**One command.** After section 1, `scripts/install-luca.ps1` does sections 2 to 4 and 10 for you: it picks the
build, reads the current edition from `https://luca.orchestratedcommons.org/latest.json` (it stops there when the container
already runs it, and refuses to go on when it cannot read the file), downloads the image file and its `.sha256`
(`https://luca.orchestratedcommons.org/<build>/luc-analytics-latest-<build>.tar.gz` and `.tar.gz.sha256`; `-BaseUrl` or
`LUCA_BASE_URL` changes the base, `-ImageFile` uses a file you have), refuses a
file whose hash does not match, loads it and runs the container with the `docker run` line of section 3. On an
upgrade it keeps the port, the volume, the restart policy and the environment you gave the old container (for
example your own `LUC_ANALYTICS_ACCESS_KEY`), writes the volume backup of section 10 into the current folder, and
removes the old container only after the new one answers `/api/health`; if it does not, it puts the old one back.
Run it again on the same edition and it says it is already up to date without a download (`-Force` re-creates the
container). It keeps the previous image as `luc-analytics:previous`: `-Rollback` goes back to it with the same
settings (run it again to go forward; it does not undo a database migration, see section 10). `-PruneOld` removes
older images. The user guide (chapter 1, "Install or upgrade with one command")
has the steps:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-luca.ps1
```

The rest of this page is the manual path.

## 1. Install Docker Desktop

1. Download Docker Desktop for Windows from docker.com and run the installer with its defaults (keep
   **Use WSL 2 instead of Hyper-V** ticked). The installer sets up WSL 2 itself; you do not install or
   configure WSL by hand. Restart Windows if it asks.
2. Start Docker Desktop. You do not need a Docker account; you can skip the sign-in.
3. Wait until Docker Desktop shows **Engine running**. Then open PowerShell and check that Docker answers:

   ```powershell
   docker version
   ```

## 2. Get the image

### The image file you were given (the private test path)

Each build has a download folder that holds its newest image file and the `.sha256` file; the app's
**?** > **Downloads** opens them (the links come from `help.downloads` in the config, or the built-in
defaults). Download both files of your build into the same folder.

The image file comes in two builds, one per processor type. The part of the file name between `beta-` and
the build is the commit (for example `105ef19`); the commands below read it from the file name, so you never
type it:

| Build | Processor | Image file | Check file |
| --- | --- | --- | --- |
| amd64 | Intel or AMD | `luc-analytics-beta-...-amd64.tar.gz` | `luc-analytics-beta-...-amd64.tar.gz.sha256` |
| arm64 | ARM (for example Snapdragon) | `luc-analytics-beta-...-arm64.tar.gz` | `luc-analytics-beta-...-arm64.tar.gz.sha256` |

To find which build your laptop needs, run this in PowerShell. It prints `AMD64` (use the amd64 build) or
`ARM64` (use the arm64 build):

```powershell
$env:PROCESSOR_ARCHITECTURE
```

Open PowerShell in the folder that holds the two files of your build. Find the image file for this laptop's processor (`$env:PROCESSOR_ARCHITECTURE`;
the newest one if there are several) and check it is the one that was sent (PowerShell-only; it prints `True` when the file
matches). Keep the same PowerShell window for the next step: `$f` holds the file name:

```powershell
$f = (Get-ChildItem ".\luc-analytics-beta-*-$($env:PROCESSOR_ARCHITECTURE.ToLower()).tar.gz" | Sort-Object LastWriteTime | Select-Object -Last 1).Name; $f
(Get-FileHash $f -Algorithm SHA256).Hash -eq (Get-Content "$f.sha256").Split(' ')[0]
```

Do not use the file if it prints `False`. Then load it and give it the short name the rest of this guide uses
(the tag is read from the file name):

```powershell
docker load -i $f
docker tag ("luc-analytics:" + ($f -replace '^luc-analytics-(beta-[0-9a-f]+)-.*$','$1')) luc-analytics
```

Both builds load under the same image name: `docker load` prints `Loaded image: luc-analytics:beta-` and
the commit.
`docker image inspect luc-analytics --format "{{.Architecture}}"` shows which build you loaded. The file
stays usable; you can delete it once the image is loaded.

### Or build it from the source

In the repository folder (needs an internet connection and takes several minutes):

```powershell
docker build -t luc-analytics .
```

## 3. Start it

```powershell
docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics
docker logs luc-analytics
```

This creates a container named `luc-analytics`, reachable only from this laptop on port 8000, that keeps
everything it stores in a Docker volume named `luc-analytics-data`. It does not start by itself after the
laptop restarts: start Docker Desktop, then the container (section 9).

## 4. Open the app

The log shows a line like:

```text
serve: open http://localhost:8000/?access_key=... (once per browser).
```

Copy that link into your browser. The app stores the key in the browser and the key disappears from the
address bar, which then shows `http://localhost:8000/`. Do this once in each browser you use. Keep the link
private: anyone who has it can use the app.

No access key ships with the app: this install generated its own on the first start and keeps it in the
`luc-analytics-data` volume. The link is printed only on that first start; section 9 shows how to read the
key again. To use your own key or rotate it, see "Install and run" in the README.

## 5. The first start is empty

On the first start the lists page is empty. That is expected: nothing is analyzed until you upload a list.
The container also writes its config to `/data/config.yaml` in the volume, with uploads turned on and
dataset downloads allowed under `/data/datasets`. Docker Desktop's **Containers** page shows the container
as healthy once the app answers.

## 6. Upload a list of locations

On the lists page press **+ New list** and choose a file from your laptop: a CSV, Excel (`.xlsx`), GeoJSON,
KML (not KMZ) or zipped shapefile (`.zip`). The browser sends the file to the app; you do not share any Windows
folder with Docker. Points need a size (a radius), which the upload page asks for.

## 7. Enter your AWS credential

The datasets come from WRI (see WRI's Data Explorer page,
https://datasets.wri.org/datasets/gnw-self-hosted-monitoring) and are read from WRI's S3 bucket, which is
publicly accessible to anyone who accepts Requester Pays. It is not free to access: every request and every
byte transferred is billed to the requester's own AWS account, that is, yours. The six main datasets read
from WRI online by default. In **Settings > Credentials**, open the card **AWS (S3 datasets)**, type the
**Access key ID** and the **Secret access key**, press **Check credentials** (free), then press **Save**;
the credential is stored encrypted in the volume. A first analysis of one location costs less than one US
cent; more locations and larger areas read more. If you do not have an AWS account,
[create one](https://aws.amazon.com/resources/create-account/) and
[make an access key](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html).
Without an AWS account, download the datasets yourself and map local folders in
**Settings > Dataset sources**.

## 8. Read the privacy notice

Read the notice at the top of **Dataset sources** before you analyze anything: reading directly from
WRI's bucket lets WRI see which parts of the data you request, which can indicate where your locations
are. To avoid that, use **Change > Download a copy to this computer** for each dataset first (a one-time
transfer cost), then analyze from the copies.

## 9. Stop, start, read the key again

```powershell
docker stop luc-analytics
docker start luc-analytics
```

(The stop and start buttons on Docker Desktop's **Containers** page do the same.) Stopping keeps
everything; the access key stays the same, so the browser stays signed in.

To read the access key again (for a new browser, or after the container was re-created):

```powershell
docker exec luc-analytics cat /data/state/access-key
```

Then open `http://localhost:8000/?access_key=<the key>` once.

## 10. Upgrade to a new image

`install-luca.ps1` (top of this page) does every step of this section. By hand:

**Back up the volume first** ([docs/release.md](release.md#upgrading-an-install) explains why, and how to
roll back). Stop the container, then write the backup into the current PowerShell folder (`${PWD}` is the
current folder in PowerShell as in Linux shells; the PowerShell form is untested here):

```powershell
docker stop luc-analytics
docker run --rm --user 0 --entrypoint tar -v luc-analytics-data:/data -v "${PWD}:/backup" luc-analytics -C /data -czf /backup/luc-analytics-data-backup.tgz .
```

The backup holds the access key, the encrypted credential store and its key: keep it as private as the
access link. Then check and load the new image file with the commands of section 2 (they pick the newest
image file in the folder and tag it), and re-create the container on the same volume:

```powershell
docker rm luc-analytics
docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics
```

Your lists, results, credentials and access key are in the volume, so they are kept and no new link is
printed. Read the changelog entries of the new version first.

## 11. Where the data lives

Everything the app stores is in the Docker volume `luc-analytics-data`, mounted at `/data` inside the
container: the config (`config.yaml`), the results database (`results.duckdb`), the access key and the
credential store's key (`state/`), the encrypted credential store and the caches (under `data/`), and
downloaded dataset copies (`datasets/`).
[docs/architecture.md](architecture.md#where-state-lives) lists each path. The volume is inside Docker
Desktop's own WSL 2 disk, not in a Windows folder; Docker Desktop's **Volumes** page shows it. Removing the
container does not remove the volume.

## 12. Uninstall

> **Warning:** removing the volume deletes every list, result, saved credential, the access key and all
> downloaded dataset copies. There is no undo. Make a backup first (section 10) if you may want them again.

```powershell
docker rm -f luc-analytics
docker volume rm luc-analytics-data
docker image rm -f $(docker image inspect luc-analytics --format "{{.Id}}")
```

The first command removes the container only (the data stays in the volume); the second deletes the data;
the third removes the image under all its names. Docker Desktop itself is removed under Windows **Settings > Apps**.

## 13. Troubleshooting

**Port 8000 is already in use.** `docker run` fails with a message that it could not bind host port
`127.0.0.1:8000` (on Linux: `address already in use`). The container was still created, so remove it, then
publish another host port, for example 8080:

```powershell
docker rm luc-analytics
docker run -d --name luc-analytics -p 127.0.0.1:8080:8000 -v luc-analytics-data:/data luc-analytics
```

The log still prints the link with port 8000: change it to `http://localhost:8080/?access_key=...`.

**"The container name "/luc-analytics" is already in use".** A container from an earlier `docker run` exists.
Start it with `docker start luc-analytics`, or remove it with `docker rm -f luc-analytics` (the volume and
its data are kept) and run again.

**Docker Desktop stays at "Engine starting", or reports a WSL timeout.** Quit Docker Desktop (right-click
its icon in the taskbar notification area, **Quit Docker Desktop**) and start it again. If it is still stuck,
run this in PowerShell, which stops the WSL 2 virtual machine Docker uses (Docker's documented fix;
untested here), then start Docker Desktop again:

```powershell
wsl --shutdown
```

**Memory.** With the WSL 2 backend, Docker can use up to half of the laptop's RAM by default (4 GB on an
8 GB laptop). To see how much Docker has, in bytes:

```powershell
docker info --format "{{.MemTotal}}"
```

The app keeps at least 3 GB for the operating system and recommends at least 2 GB for itself, so Docker
needs 5 GB or more; on an 8 GB laptop give it 5 to 6 GB, and close other large programs while it analyses. With the WSL 2 backend this is set outside Docker
Desktop, in the file `.wslconfig` in your Windows user folder (`C:\Users\<you>\.wslconfig`; create it if it
does not exist) (untested here):

```text
[wsl2]
memory=6GB
```

Then run `wsl --shutdown` in PowerShell and start Docker Desktop again. In the app, **Settings > Memory**
asks for the **Host / VM memory limit (GB)** when it cannot detect it (inside Docker Desktop it usually
cannot): enter the memory Docker has. The app limits its own allocation to that figure minus the reserve.

**The app does not answer.** `docker logs luc-analytics` shows what the app reported. `docker ps -a`
shows whether the container is running.
