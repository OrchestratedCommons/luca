#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# install-luca.sh - install or upgrade LUC Analytics with one command (macOS and Linux, Docker).
#
#   bash install-luca.sh                       install the latest edition for this computer, or upgrade to it
#   bash install-luca.sh --rollback            go back to the previous image (run it again to undo)
#   bash install-luca.sh --image-file FILE     use an image file you already have (FILE.sha256 must be next to it)
#
# It reads <base>/latest.json for the current edition first; if the container already runs it, it stops there.
# Otherwise it downloads <base>/<arch>/luc-analytics-latest-<arch>.tar.gz and its .sha256, checks the hash, loads
# and tags the image, then starts the container (first install) or replaces it (back up the volume, keep the
# volume, port, environment and restart policy). If the new container does not answer /api/health in time, the
# old one comes back. Options: --base-url URL (or LUCA_BASE_URL)  --image-file FILE  --sha256-file FILE
#   --arch amd64|arm64  --port N  --backup-dir DIR  --no-backup  --health-timeout SECONDS  --force  --rollback
#   --prune-old  --no-browser  --no-shortcut  -h|--help
# Bash 3.2 compatible (macOS).
set -euo pipefail

# The one place for the download location: <base>/latest.json and <base>/<arch>/luc-analytics-latest-<arch>.tar.gz.
LUCA_BASE_URL_DEFAULT="https://luca.orchestratedcommons.org"

# The names and the run command of the docs (01-install-and-start.md "Start the container").
NAME="luc-analytics"
BACKUP_NAME="luc-analytics-backup"
VOLUME="luc-analytics-data"
IMAGE="luc-analytics"
PREVIOUS="luc-analytics:previous"
HOST_IP_DEFAULT="127.0.0.1"
PORT_DEFAULT="8000"

base_url="${LUCA_BASE_URL:-$LUCA_BASE_URL_DEFAULT}"
image_file=""; sha_file=""; arch=""; port=""; backup_dir="$PWD"; do_backup=1
health_timeout=180; force=0; prune=0; browser=1; rollback_mode=0; shortcut=1
[ -n "${LUCA_NO_BROWSER:-}" ] && browser=0

say() { printf 'install-luca: %s\n' "$*"; }
die() { printf 'install-luca: ERROR: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '3,16p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --base-url) base_url="${2:?}"; shift 2 ;;
        --image-file) image_file="${2:?}"; shift 2 ;;
        --sha256-file) sha_file="${2:?}"; shift 2 ;;
        --arch) arch="${2:?}"; shift 2 ;;
        --port) port="${2:?}"; shift 2 ;;
        --backup-dir) backup_dir="${2:?}"; shift 2 ;;
        --no-backup) do_backup=0; shift ;;
        --health-timeout) health_timeout="${2:?}"; shift 2 ;;
        --force) force=1; shift ;;
        --rollback) rollback_mode=1; shift ;;
        --prune-old) prune=1; shift ;;
        --no-browser) browser=0; shift ;;
        --no-shortcut) shortcut=0; shift ;;
        -h|--help) usage 0 ;;
        *) printf 'install-luca: unknown option: %s\n' "$1" >&2; usage 2 ;;
    esac
done
case "$health_timeout" in ''|*[!0-9]*) die "--health-timeout must be a number of seconds" ;; esac
case "$port" in *[!0-9]*) die "--port must be a number" ;; esac
[ "$rollback_mode" = 1 ] && [ -n "$image_file" ] && die "Use --rollback or --image-file, not both."

workdir="$(mktemp -d "${TMPDIR:-/tmp}/luca.XXXXXX")"
trap 'rm -rf "$workdir"' EXIT

# 1. Docker: the command must exist and the engine must run.
command -v docker >/dev/null 2>&1 || die "Docker is not installed. Install Docker Desktop, start it, then run this script again."
command -v curl >/dev/null 2>&1 || die "curl is not installed. Install curl, then run this script again."
server_arch="$(docker version --format '{{.Server.Arch}}' 2>/dev/null)" \
    || die "Docker does not run. Start Docker Desktop, wait until the engine runs, then run this script again."

# 2. Architecture: arm64 on Apple Silicon, also when this shell runs under Rosetta.
detect_arch() {
    if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then echo arm64; return; fi
    case "$(uname -m)" in
        x86_64|amd64) echo amd64 ;;
        arm64|aarch64) echo arm64 ;;
        *) echo "" ;;
    esac
}
if [ -z "$arch" ]; then
    arch="$(detect_arch)"
    [ -n "$arch" ] || die "Unknown processor type $(uname -m). Use --arch amd64 or --arch arm64."
    if [ -n "$server_arch" ] && [ "$server_arch" != "$arch" ] && { [ "$server_arch" = amd64 ] || [ "$server_arch" = arm64 ]; }; then
        say "This computer reports $arch, but the Docker engine runs $server_arch. The script uses $server_arch."
        arch="$server_arch"
    fi
fi
case "$arch" in amd64|arm64) ;; *) die "--arch must be amd64 or arm64" ;; esac

exists() { docker container inspect "$1" >/dev/null 2>&1; }
image_id() { docker image inspect --format '{{.Id}}' "$1" 2>/dev/null; }
# The edition of an image: its luc-analytics:<edition> tag (not latest or previous), else its build commit.
edition_of() {
    local e
    e="$(docker image inspect --format '{{range .RepoTags}}{{println .}}{{end}}' "$1" 2>/dev/null \
        | sed -n 's/^luc-analytics:\(.*\)$/\1/p' | grep -vxE 'latest|previous' | head -n 1 || true)"
    [ -n "$e" ] || e="build-$(build_commit_of "$1")"
    printf '%s' "$e"
}
build_commit_of() {
    docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null \
        | sed -n 's/^LUC_ANALYTICS_BUILD_COMMIT=//p' | head -n 1 || true
}
# The edition of <arch> in latest.json: the "edition" string of the "<arch>" object (a small JSON reader, no jq).
manifest_edition() {
    tr -d '\r\n\t' < "$1" | awk -v want="$2" '
    { s = $0; n = length(s); depth = 0; key = ""; inarch = 0; i = 1
      while (i <= n) {
        c = substr(s, i, 1)
        if (c == "\"") {
          j = i + 1; str = ""
          while (j <= n && substr(s, j, 1) != "\"") { if (substr(s, j, 1) == "\\") j++; str = str substr(s, j, 1); j++ }
          i = j + 1; rest = substr(s, i); sub(/^ */, "", rest)
          if (substr(rest, 1, 1) == ":") { key = str; continue }
          if (inarch && depth == 2 && key == "edition") { print str; exit }
          key = ""; continue
        }
        if (c == "{") { depth++; if (depth == 2 && key == want) inarch = 1; key = "" }
        else if (c == "}") { if (depth == 2) inarch = 0; depth-- }
        else if (c == "[") { key = "" }
        i++
      }
    }'
}

# The one definition of the run command: docker run -d --name luc-analytics -p 127.0.0.1:8000:8000
# -v luc-analytics-data:/data luc-analytics, plus the restart policy and env file of an upgraded install.
run_container() {
    local ip="$1" hport="$2" vol="$3" restart="$4" envfile="$5" pub
    if [ -n "$ip" ]; then pub="$ip:$hport:8000"; else pub="$hport:8000"; fi
    set -- run -d --name "$NAME"
    if [ -n "$restart" ]; then set -- "$@" --restart "$restart"; fi
    if [ -n "$envfile" ]; then set -- "$@" --env-file "$envfile"; fi
    set -- "$@" -p "$pub" -v "$vol:/data" "$IMAGE"
    docker "$@" >/dev/null
}

wait_healthy() {
    local ip="$1" hport="$2" waited=0 code
    case "$ip" in ''|0.0.0.0|::) ip="127.0.0.1" ;; esac
    while [ "$waited" -lt "$health_timeout" ]; do
        code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://$ip:$hport/api/health" 2>/dev/null || true)"
        [ "$code" = "200" ] && return 0
        sleep 2; waited=$((waited + 2))
    done
    return 1
}

open_url() {
    say "Open LUC Analytics at: $1"
    [ "$browser" = 1 ] || return 0
    if command -v open >/dev/null 2>&1 && [ "$(uname -s)" = Darwin ]; then open "$1" || true
    elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1 || true
    fi
}

# The one place the link to the app is made: http://localhost:<port>/?access_key=<key> from the key in the
# container, or the bare URL when no key is readable. $2 = welcome adds &welcome=1 (the first-run link only).
access_link() {
    local lport="$1" lkey
    lkey="$(docker exec "$NAME" cat /data/state/access-key 2>/dev/null | tr -d '\r\n' || true)"
    if [ -z "$lkey" ]; then printf 'http://localhost:%s/' "$lport"; return 0; fi
    if [ "${2:-}" = welcome ]; then printf 'http://localhost:%s/?access_key=%s&welcome=1' "$lport" "$lkey"
    else printf 'http://localhost:%s/?access_key=%s' "$lport" "$lkey"; fi
}

# write_shortcut LINK: the "LUC Analytics" shortcut (private to this user), always the key link without welcome=1.
write_one_shortcut() { # write_one_shortcut FILE CONTENT
    if mkdir -p "$(dirname "$1")" && ( umask 077; printf '%s\n' "$2" > "$1" ) && chmod 600 "$1"; then
        say "Shortcut written: $1"
    else
        say "Could not write the shortcut $1."
        return 1
    fi
}
write_shortcut() {
    local link="${1%\&welcome=1}" home="${HOME:-}"
    local written="" failed=0
    try_shortcut() { # try_shortcut FILE CONTENT
        if write_one_shortcut "$1" "$2"; then
            written="${written:+$written, }$1"
        else
            failed=$((failed + 1))
        fi
    }
    [ "$shortcut" = 1 ] || return 0
    case "$link" in
        *access_key=*) ;;
        *) say "No shortcut written: the access key could not be read, and a link without it opens the locked page. Re-run this script when the app runs."; return 0 ;;
    esac
    [ -n "$home" ] || { say "No shortcut written: HOME is not set."; return 0; }
    if [ "$(uname -s)" = Darwin ]; then
        try_shortcut "$home/Desktop/LUC Analytics.webloc" "<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<plist version=\"1.0\"><dict><key>URL</key><string>$link</string></dict></plist>"
    else
        local desk="[Desktop Entry]
Type=Link
Name=LUC Analytics
URL=$link"
        try_shortcut "$home/.local/share/applications/luc-analytics.desktop" "$desk"
        if [ -d "$home/Desktop" ]; then try_shortcut "$home/Desktop/luc-analytics.desktop" "$desk"; fi
    fi
    if [ -n "$written" ] && [ "$failed" = 0 ]; then
        say "Your \"LUC Analytics\" shortcut is in your applications menu (and on your desktop where there is one). Keep it private: it holds your access key."
    elif [ -n "$written" ]; then
        say "Your \"LUC Analytics\" shortcut is written to $written only; the other place could not be written (see above). Keep it private: it holds your access key."
    else
        say "Could not create the shortcut. The app still runs; re-run this script to try again."
    fi
    return 0
}

# open_app PORT [welcome]: print and open the app link, then (re)write the shortcut.
open_app() {
    local link
    link="$(access_link "$1" "${2:-}")"
    case "$link" in
        *access_key=*) say "Keep this link private: anyone with it can use the app." ;;
        *) say "Find the link with the access key with: docker logs $NAME" ;;
    esac
    open_url "$link"
    write_shortcut "$link"
}

prune_old() {
    local keep1="$1" keep2="$2" tag id
    docker image ls --no-trunc --format '{{.Repository}}:{{.Tag}} {{.ID}}' "$IMAGE" > "$workdir/images"
    while read -r tag id; do
        case "$tag" in *'<none>'*) continue ;; esac
        if [ "$id" != "$keep1" ] && [ "$id" != "$keep2" ]; then
            say "Removing the old image $tag"
            docker image rm "$tag" >/dev/null || say "Could not remove $tag (it is possibly in use)."
        fi
    done < "$workdir/images"
}

old_id=""
if exists "$NAME"; then old_id="$(docker container inspect --format '{{.Image}}' "$NAME")"; fi
current_exit() { # the container already runs the wanted image
    local hport
    [ "$(docker container inspect --format '{{.State.Running}}' "$NAME")" = true ] || docker start "$NAME" >/dev/null
    # shellcheck disable=SC2016  # a Go template, not a shell expression
    hport="$(docker container inspect --format '{{range $p, $b := .HostConfig.PortBindings}}{{if eq $p "8000/tcp"}}{{range $b}}{{.HostPort}}{{"\n"}}{{end}}{{end}}{{end}}' "$NAME" | head -n 1)"
    say "LUC Analytics $1 is already up to date. Nothing was downloaded. Use --force to make the container again."
    open_app "${hport:-$PORT_DEFAULT}"
    exit 0
}

# 3. The image to run: the previous one (--rollback), a local file, or the edition of latest.json.
new_id=""; version=""
if [ "$rollback_mode" = 1 ]; then
    [ -n "$old_id" ] || die "LUC Analytics is not installed, so there is nothing to roll back."
    new_id="$(image_id "$PREVIOUS")" || die "There is no previous image on this computer ($PREVIOUS). Nothing was changed."
    [ "$new_id" != "$old_id" ] || die "The previous image is the one that runs now. Nothing was changed."
    version="$(edition_of "$new_id")"
    say "Going back to the previous image $version"
    force=1
elif [ -z "$image_file" ]; then
    base_url="${base_url%/}"
    say "Reading $base_url/latest.json"
    curl -fsSL --retry 3 -o "$workdir/latest.json" "$base_url/latest.json" \
        || die "Could not read $base_url/latest.json, so the script cannot tell which edition is current. Make sure that you are online, or use --image-file. Nothing was changed."
    version="$(manifest_edition "$workdir/latest.json" "$arch" || true)"
    case "$version" in
        ''|[.-]*|*[!A-Za-z0-9._-]*) die "Could not find the $arch edition in $base_url/latest.json (the file cannot be parsed). Nothing was changed." ;;
    esac
    say "The current $arch edition is $version"
    tag_id="$(image_id "$IMAGE:$version" || true)"
    if [ -n "$old_id" ] && [ "$force" = 0 ]; then
        if [ -n "$tag_id" ] && [ "$tag_id" = "$old_id" ]; then current_exit "$version"; fi
        c="$(build_commit_of "$old_id")"
        if [ -n "$c" ] && [ "$c" != unknown ] && [ "${version##*-}" = "$c" ]; then current_exit "$version"; fi
    fi
    if [ -n "$tag_id" ] && [ "$force" = 0 ]; then
        new_id="$tag_id"
        say "The image $IMAGE:$version is already on this computer. Nothing to download."
    else
        file="luc-analytics-latest-$arch.tar.gz"
        image_file="$workdir/$file"
        sha_file="$workdir/$file.sha256"
        say "Downloading $base_url/$arch/$file.sha256"
        curl -fsSL --retry 3 -o "$sha_file" "$base_url/$arch/$file.sha256" \
            || die "Could not download $base_url/$arch/$file.sha256. Make sure that you are online, or use --image-file. Nothing was changed."
        say "Downloading $base_url/$arch/$file (approximately 300 MB)"
        curl -fL --retry 3 -o "$image_file" "$base_url/$arch/$file" \
            || { rm -f "$image_file"; die "Could not download $base_url/$arch/$file. Make sure that you are online, or use --image-file. Nothing was changed."; }
    fi
else
    [ -f "$image_file" ] || die "The image file $image_file does not exist."
    [ -n "$sha_file" ] || sha_file="$image_file.sha256"
    [ -f "$sha_file" ] || die "The checksum file $sha_file does not exist. Put it next to the image file or use --sha256-file."
    say "Using the image file $image_file"
fi

# 4. A file to load: check the hash ("hash  filename"; only the hash counts), load it, tag it with the edition.
sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
    elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
    else openssl dgst -sha256 -r "$1" | cut -d' ' -f1
    fi
}
if [ -z "$new_id" ]; then
    expected="$(tr -d '\r' < "$sha_file" | awk 'NF { print tolower($1); exit }')"
    case "$expected" in
        *[!0-9a-f]*|'') die "The checksum file $sha_file does not contain a SHA-256 value. Nothing was changed." ;;
    esac
    [ "${#expected}" -eq 64 ] || die "The checksum file $sha_file does not contain a SHA-256 value. Nothing was changed."
    say "Checking $(wc -c < "$image_file" | tr -d ' ') bytes"
    actual="$(sha256_of "$image_file" | tr 'A-F' 'a-f')"
    if [ "$actual" != "$expected" ]; then
        case "$image_file" in "$workdir"/*) rm -f "$image_file" ;; esac
        die "The image file is not correct (checksum mismatch). Download it again. Nothing was changed."
    fi
    say "Checksum OK ($actual)"
    load_out="$(docker load -i "$image_file")" || die "docker load failed. Nothing was changed."
    case "$image_file" in "$workdir"/*) rm -f "$image_file" ;; esac
    ref="$(printf '%s\n' "$load_out" | sed -n 's/^Loaded image: //p' | tail -n 1)"
    [ -n "$ref" ] || ref="$(printf '%s\n' "$load_out" | sed -n 's/^Loaded image ID: //p' | tail -n 1)"
    [ -n "$ref" ] || die "docker load did not report an image."
    new_id="$(image_id "$ref")" || die "Cannot read the loaded image $ref."
    loaded="${ref#luc-analytics:}"
    if [ -n "$version" ] && [ "$loaded" != "$ref" ] && [ "$loaded" != "$version" ]; then
        die "The download folder changed during the download (latest.json says $version, the file is $loaded). Run the script again. Nothing was changed."
    fi
    if [ -z "$version" ]; then
        if [ "$loaded" != "$ref" ]; then version="$loaded"; else version="$(edition_of "$new_id")"; fi
    fi
    docker tag "$new_id" "$IMAGE:$version" >/dev/null || die "docker tag failed."
    say "Loaded $IMAGE:$version"
fi
image_arch="$(docker image inspect --format '{{.Architecture}}' "$new_id" 2>/dev/null || echo "")"
if [ -n "$image_arch" ] && [ "$image_arch" != "$arch" ]; then
    die "The image is for $image_arch, but this computer needs $arch. Get the $arch image file."
fi

# 5a. First install (no container): the docs' run command; the volume and the access key come on the first start.
if [ -z "$old_id" ]; then
    docker tag "$new_id" "$IMAGE" >/dev/null || die "docker tag failed."
    hport="${port:-$PORT_DEFAULT}"
    say "Starting a new container $NAME on port $hport (volume $VOLUME)"
    run_container "$HOST_IP_DEFAULT" "$hport" "$VOLUME" "" "" \
        || die "docker run failed. If port $hport is in use, run this script again with --port 8080."
    wait_healthy "$HOST_IP_DEFAULT" "$hport" \
        || die "The app did not answer in $health_timeout seconds. Read the log with: docker logs $NAME"
    [ "$prune" = 1 ] && prune_old "$new_id" "$new_id"
    say "LUC Analytics $version is installed."
    open_app "$hport" welcome
    exit 0
fi

# 5b. Replace the container: read the settings of the old one.
[ "$new_id" = "$old_id" ] && [ "$force" = 0 ] && current_exit "$version"
cfmt() { docker container inspect --format "$1" "$NAME"; }
# shellcheck disable=SC2016  # a Go template, not a shell expression
bind="$(cfmt '{{range $p, $b := .HostConfig.PortBindings}}{{if eq $p "8000/tcp"}}{{range $b}}{{.HostIp}} {{.HostPort}}{{"\n"}}{{end}}{{end}}{{end}}' | head -n 1)"
case "$bind" in
    ' '*) old_ip=""; old_port="${bind# }" ;;
    *' '*) old_ip="${bind%% *}"; old_port="${bind#* }" ;;
    *) old_ip="$HOST_IP_DEFAULT"; old_port="$PORT_DEFAULT" ;;
esac
[ -n "$port" ] && old_port="$port"
mount="$(cfmt '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}}|{{.Name}}|{{.Source}}{{end}}{{end}}')"
case "$mount" in
    volume\|*) old_vol="$(printf '%s' "$mount" | cut -d'|' -f2)" ;;
    bind\|*) old_vol="$(printf '%s' "$mount" | cut -d'|' -f3-)" ;;
    *) old_vol="$VOLUME" ;;
esac
restart="$(cfmt '{{.HostConfig.RestartPolicy.Name}}{{if gt .HostConfig.RestartPolicy.MaximumRetryCount 0}}:{{.HostConfig.RestartPolicy.MaximumRetryCount}}{{end}}')"
case "$restart" in no|'') restart="" ;; esac
running="$(cfmt '{{.State.Running}}')"
old_version="$(edition_of "$old_id")"
exists "$BACKUP_NAME" && die "A container $BACKUP_NAME exists from an earlier upgrade. Remove it (docker rm $BACKUP_NAME) or rename it, then run this script again. Nothing was changed."

# Your settings in the environment (for example LUC_ANALYTICS_ACCESS_KEY): the container's variables that
# the old image does not set. They go to the new container in a private file, not on the command line.
cfmt '{{range .Config.Env}}{{println .}}{{end}}' | grep -v '^$' > "$workdir/env.container" || true
if docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$old_id" > "$workdir/env.image" 2>/dev/null; then
    grep -vxF -f "$workdir/env.image" "$workdir/env.container" > "$workdir/env.user" || true
else
    grep '^LUC_ANALYTICS_' "$workdir/env.container" \
        | grep -vE '^LUC_ANALYTICS_(CONFIG|STATE_DIR|BUILD_COMMIT)=' > "$workdir/env.user" || true
fi
envfile=""
if [ -s "$workdir/env.user" ]; then
    chmod 600 "$workdir/env.user"; envfile="$workdir/env.user"
    say "Keeping your environment settings: $(cut -d= -f1 "$workdir/env.user" | tr '\n' ' ')"
fi

say "Stopping $NAME"
docker stop "$NAME" >/dev/null || die "docker stop failed."
backup_file=""
if [ "$do_backup" = 1 ]; then
    mkdir -p "$backup_dir"
    backup_dir="$(cd "$backup_dir" && pwd)"
    backup_file="luc-analytics-data-backup-$(date +%Y%m%d-%H%M%S).tgz"
    say "Writing the backup $backup_dir/$backup_file"
    if ! docker run --rm --user 0 --entrypoint tar -v "$old_vol:/data" -v "$backup_dir:/backup" "$old_id" \
            -C /data -czf "/backup/$backup_file" . >/dev/null; then
        docker start "$NAME" >/dev/null || true
        die "The backup failed. The old container runs again. Nothing was changed."
    fi
fi
docker rename "$NAME" "$BACKUP_NAME" >/dev/null || { docker start "$NAME" >/dev/null || true; die "docker rename failed. Nothing was changed."; }

rollback() {
    say "The new version did not start correctly. Going back to the old container."
    docker logs --tail 30 "$NAME" 2>&1 | sed 's/^/    /' || true
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    docker rename "$BACKUP_NAME" "$NAME" >/dev/null
    docker tag "$old_id" "$IMAGE" >/dev/null || true
    [ "$running" = true ] && docker start "$NAME" >/dev/null
    say "ROLLED BACK: the old container $NAME is back, with the same volume."
    [ -n "$backup_file" ] && say "If the old version shows errors with your data, restore the backup $backup_dir/$backup_file (see the user guide, \"Upgrade to a new image\")."
    exit 1
}

docker tag "$new_id" "$IMAGE" >/dev/null || rollback
say "Starting $version in a new container $NAME (port $old_port, volume $old_vol)"
run_container "$old_ip" "$old_port" "$old_vol" "$restart" "$envfile" || rollback
wait_healthy "$old_ip" "$old_port" || rollback
docker rm "$BACKUP_NAME" >/dev/null || say "Could not remove the container $BACKUP_NAME. Remove it later with: docker rm $BACKUP_NAME"
if [ "$old_id" != "$new_id" ]; then
    docker tag "$old_id" "$PREVIOUS" >/dev/null || say "Could not tag the previous image as $PREVIOUS."
fi
[ "$prune" = 1 ] && prune_old "$new_id" "$(image_id "$PREVIOUS" || echo "$old_id")"
if [ "$old_id" = "$new_id" ]; then
    say "LUC Analytics $version runs in a new container."
elif [ "$rollback_mode" = 1 ]; then
    say "LUC Analytics is back on $version. To go to $old_version again, run this script with --rollback."
else
    say "LUC Analytics is upgraded to $version. The previous image ($old_version) stays: to go back, run this script with --rollback."
fi
[ -n "$backup_file" ] && say "Backup of your data: $backup_dir/$backup_file"
open_app "$old_port"
