#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Tests for scripts/install-luca.sh with a fake `docker` (tests/install/fake_docker.py) on PATH and a local
# http server on a random port that serves latest.json and the <arch>/luc-analytics-latest-<arch>.tar.gz files.
# Cases: docker not running, latest.json missing or unreadable, bad checksum, first install, already up to date
# (nothing downloaded), upgrade that keeps the env/volume/port/restart policy, health failure with rollback, a
# left-over backup container, an edition mismatch, offline --image-file, --prune-old, --force, --rollback and
# the arch of the Docker engine. Exit 0 = all pass.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
script="${INSTALL_SCRIPT:-$repo/scripts/install-luca.sh}"
python="${PYTHON:-python3}"

t="$(mktemp -d "${TMPDIR:-/tmp}/luca-test.XXXXXX")"
srv_pid=""
cleanup() { [ -n "$srv_pid" ] && kill "$srv_pid" 2>/dev/null; rm -rf "$t"; }
trap cleanup EXIT

mkdir -p "$t/bin" "$t/www/amd64" "$t/www/arm64" "$t/backups" "$t/tmp" "$t/work"
printf '#!/bin/sh\nexec %s "%s/fake_docker.py" "$@"\n' "$python" "$here" > "$t/bin/docker"
chmod +x "$t/bin/docker"
mkdir -p "$t/home"
export HOME="$t/home" PATH="$t/bin:$PATH" FAKE_DOCKER_STATE="$t/state.json" FAKE_HTTP_ROOT="$t/www" LUCA_NO_BROWSER=1

# The http server: port 0 = a random free port, read back from its first output line. It logs each request.
(cd "$t/www" && exec "$python" -u -m http.server 0 --bind 127.0.0.1 > "$t/http.out" 2>&1) &
srv_pid=$!
port=""
for _ in $(seq 1 50); do
    port="$(sed -n 's/.* port \([0-9][0-9]*\).*/\1/p' "$t/http.out" | head -n 1)"
    [ -n "$port" ] && break
    sleep 0.1
done
[ -n "$port" ] || { echo "FAIL: http server did not start"; cat "$t/http.out"; exit 1; }
base="http://127.0.0.1:$port"

passed=0; failed=0
expect() { local name="$1"; shift; if "$@"; then passed=$((passed + 1)); echo "ok   $name"; else
    failed=$((failed + 1)); echo "FAIL $name"; sed 's/^/     | /' "$t/out" | tail -n 25; fi; }
eq() { [ "$1" = "$2" ] || { echo "     expected: $2"; echo "     actual:   $1"; return 1; }; }
open_line() { grep -- 'Open LUC Analytics at:' "$t/out"; }
open_line_is() { eq "$(open_line)" "install-luca: Open LUC Analytics at: $1"; }
sc="$t/home/.local/share/applications/luc-analytics.desktop"
no_welcome() { ! grep -q welcome "$1"; }
mode_600() { eq "$(stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1")" 600; }
out_has() { grep -q -- "$1" "$t/out"; }
out_lacks() { ! out_has "$@"; }
log_since_has() { tail -n +"$(( $1 + 1 ))" "$t/state.json.log" | grep -qE -- "$2"; }
log_since_lacks() { ! log_since_has "$@"; }
# st EXPR: evaluate EXPR on the fake state s; strings print raw, the rest as JSON.
st() { "$python" -c 'import json,sys; s=json.load(open(sys.argv[2])); v=eval(sys.argv[1]); print(v if isinstance(v,str) else json.dumps(v))' "$1" "$t/state.json"; }
calls() { wc -l < "$t/state.json.log" | tr -d ' '; }
http_mark() { wc -l < "$t/http.out" | tr -d ' '; }
http_since_lacks() { ! tail -n +"$(( $1 + 1 ))" "$t/http.out" | grep -q -- "$2"; }
rc_is() { [ "$rc" -eq "$1" ]; }

# latest.json: an "edition" decoy inside a nested object and a different key order per arch test the reader.
ed_amd64=""; ed_arm64=""
manifest() {
    printf '{\n  "arm64": {\n    "edition": "%s",\n    "tarball": {"source": "x.tar.gz", "size": 1, "url": "u"}\n  },\n  "amd64": {\n    "tarball": {"edition": "decoy-0000000", "size": 2},\n    "edition": "%s"\n  }\n}\n' \
        "$ed_arm64" "$ed_amd64" > "$t/www/latest.json"
}
publish() { # publish TAG ARCH [bad|mismatch]: the file in the folder of ARCH and the edition in latest.json
    local f="$t/www/$2/luc-analytics-latest-$2.tar.gz" h ed="${1#luc-analytics:}"
    printf 'fake-image %s %s\n' "$1" "$2" > "$f"
    h="$(sha256sum "$f" | cut -d' ' -f1)"
    [ "${3:-}" = bad ] && h="$(printf '%s' "$h" | tr '0-9a-f' '1-9a-f0')"
    [ "${3:-}" = mismatch ] && ed="beta-9999999"
    printf '%s  luc-analytics-latest-%s.tar.gz\n' "$h" "$2" > "$f.sha256"
    if [ "$2" = amd64 ]; then ed_amd64="$ed"; else ed_arm64="$ed"; fi
    manifest
}
install() { (cd "$t/work" && TMPDIR="$t/tmp" bash "$script" --base-url "$base" --backup-dir "$t/backups" \
    --health-timeout 6 "$@" > "$t/out" 2>&1); }

# 0. Docker does not run.
: > "$t/state.json.log"
FAKE_DOCKER_DOWN=1 install; rc=$?
expect "docker down: exit 1" rc_is 1
expect "docker down: clear message" out_has "Docker does not run"

# 1. latest.json missing (404) or not parseable: fail closed, nothing downloaded or changed.
n="$(calls)"; h="$(http_mark)"; install; rc=$?
expect "no latest.json: exit 1" rc_is 1
expect "no latest.json: says why" out_has "Could not read $base/latest.json"
expect "no latest.json: no image download" http_since_lacks "$h" "tar.gz"
expect "no latest.json: no docker change" log_since_lacks "$n" '"(load|run|tag)"'
printf '{"amd64": {"tarball": {"edition": "beta-1"}}}\n' > "$t/www/latest.json"
n="$(calls)"; install; rc=$?
expect "unparseable latest.json: exit 1" rc_is 1
expect "unparseable latest.json: says why" out_has "cannot be parsed"
expect "unparseable latest.json: no docker change" log_since_lacks "$n" '"(load|run|tag)"'

# 2. Bad checksum: refused before docker load, nothing left in the temp folder.
publish luc-analytics:beta-1111111 amd64 bad
n="$(calls)"; install; rc=$?
expect "bad checksum: exit 1" rc_is 1
expect "bad checksum: message" out_has "checksum mismatch"
expect "bad checksum: no docker load" log_since_lacks "$n" '"load"'
expect "bad checksum: the download is deleted" eq "$(ls -A "$t/tmp")" ""

# 3. First install: the exact run command of the docs (port from --port), key link printed.
publish luc-analytics:beta-1111111 amd64
install --port "$port"; rc=$?
expect "first install: exit 0" rc_is 0
expect "first install: the edition from latest.json" out_has "current amd64 edition is beta-1111111"
expect "first install: the run command of the docs" grep -qxF \
    '["run", "-d", "--name", "luc-analytics", "-p", "127.0.0.1:'"$port"':8000", "-v", "luc-analytics-data:/data", "luc-analytics"]' \
    "$t/state.json.log"
expect "first install: volume created" eq "$(st 's["volumes"]')" '["luc-analytics-data"]'
expect "first install: access key link" out_has "?access_key=fakekey-0123456789abcdef"
expect "first install: the opened link has the key and welcome=1" open_line_is "http://localhost:$port/?access_key=fakekey-0123456789abcdef&welcome=1"
expect "first install: shortcut holds the key link without welcome=1" grep -qxF "URL=http://localhost:$port/?access_key=fakekey-0123456789abcdef" "$sc"
expect "first install: shortcut is a Link named LUC Analytics" grep -qxF "Name=LUC Analytics" "$sc"
expect "first install: shortcut mode 600" mode_600 "$sc"
expect "first install: no welcome=1 in the shortcut" no_welcome "$sc"
expect "first install: tagged with the edition and luc-analytics" eq "$(st 'sorted(t for i in s["images"].values() for t in i["tags"])')" \
    '["luc-analytics:beta-1111111", "luc-analytics:latest"]'
v1="$(st 's["containers"]["luc-analytics"]["image"]')"

# 4. Same edition again: already up to date, nothing downloaded, no new container.
n="$(calls)"; h="$(http_mark)"; install; rc=$?
expect "up to date: exit 0" rc_is 0
expect "up to date: message" out_has "already up to date"
expect "up to date: the opened link has the key, no welcome=1" open_line_is "http://localhost:$port/?access_key=fakekey-0123456789abcdef"
expect "up to date: shortcut rewritten" grep -qxF "URL=http://localhost:$port/?access_key=fakekey-0123456789abcdef" "$sc"
expect "up to date: only latest.json read" http_since_lacks "$h" "tar.gz"
expect "up to date: no load/stop/run/rename" log_since_lacks "$n" '"(load|run|stop|rename)"'
# The edition tag is gone (for example removed by hand): the build commit of the image still says current.
docker image rm luc-analytics:beta-1111111 >/dev/null
h="$(http_mark)"; install; rc=$?
expect "up to date by build commit: exit 0" rc_is 0
expect "up to date by build commit: nothing downloaded" http_since_lacks "$h" "tar.gz"
docker tag luc-analytics luc-analytics:beta-1111111

# 5. Upgrade: a container made by hand with an env key, another env and a restart policy; all are kept.
docker rm -f luc-analytics >/dev/null
LUC_ANALYTICS_ACCESS_KEY=my-own-key-1234567890 docker run -d --name luc-analytics --restart unless-stopped \
    -e TZ=Europe/Lisbon -e LUC_ANALYTICS_ACCESS_KEY -p "127.0.0.1:$port:8000" -v luc-analytics-data:/data luc-analytics >/dev/null
publish luc-analytics:beta-2222222 amd64
n="$(calls)"; install; rc=$?
expect "upgrade: exit 0" rc_is 0
expect "upgrade: message" out_has "upgraded to beta-2222222"
expect "upgrade: the opened link has the key, no welcome=1" open_line_is "http://localhost:$port/?access_key=fakekey-0123456789abcdef"
expect "upgrade: shortcut written" grep -qxF "URL=http://localhost:$port/?access_key=fakekey-0123456789abcdef" "$sc"
expect "upgrade: rollback hint" out_has "previous image (beta-1111111) stays: to go back, run this script with --rollback"
expect "upgrade: user env kept, image env from the new image" eq \
    "$(st 'sorted(e for e in s["containers"]["luc-analytics"]["env"] if not e.startswith(("PATH", "LUC_ANALYTICS_CONFIG", "LUC_ANALYTICS_STATE")))')" \
    '["LUC_ANALYTICS_ACCESS_KEY=my-own-key-1234567890", "LUC_ANALYTICS_BUILD_COMMIT=2222222", "TZ=Europe/Lisbon"]'
expect "upgrade: key not on any command line" log_since_lacks "$n" 'my-own-key'
expect "upgrade: port, volume, restart kept" eq \
    "$(st '[s["containers"]["luc-analytics"][k] for k in ("ip", "port", "volume", "restart")]')" \
    '["127.0.0.1", "'"$port"'", "luc-analytics-data", "unless-stopped"]'
backups() { set -- "$t"/backups/luc-analytics-data-backup-*.tgz; [ -e "$1" ] && echo $#; }
expect "upgrade: backup file written" eq "$(backups)" 1
expect "upgrade: backup made with the old image" log_since_has "$n" '"tar".*"'"$v1"'"'
expect "upgrade: backup container removed" eq "$(st 'sorted(s["containers"])')" '["luc-analytics"]'
expect "upgrade: previous image kept and tagged previous" eq "$(st 'sorted(s["images"]["'"$v1"'"]["tags"])')" \
    '["luc-analytics:beta-1111111", "luc-analytics:previous"]'
v2="$(st 's["containers"]["luc-analytics"]["image"]')"

# 6. Health failure: the new container never answers -> rollback to the old one.
publish luc-analytics:beta-3333333 amd64
FAKE_UNHEALTHY=luc-analytics:beta-3333333 install; rc=$?
expect "health fail: exit 1" rc_is 1
expect "health fail: ROLLED BACK" out_has "ROLLED BACK"
expect "health fail: points to the backup file" out_has "restore the backup"
expect "health fail: old container back and running" eq \
    "$(st '[s["containers"]["luc-analytics"]["image"], s["containers"]["luc-analytics"]["running"]]')" '["'"$v2"'", true]'
expect "health fail: no backup container left" eq "$(st 'sorted(s["containers"])')" '["luc-analytics"]'
expect "health fail: luc-analytics tag on the old image" eq "$(st '"luc-analytics:latest" in s["images"]["'"$v2"'"]["tags"]')" true
expect "health fail: previous tag unchanged" eq "$(st '"luc-analytics:previous" in s["images"]["'"$v1"'"]["tags"]')" true
expect "health fail: env key kept" eq "$(st 'any("my-own-key" in e for e in s["containers"]["luc-analytics"]["env"])')" true

# 7. A left-over backup container: refused, nothing changed.
docker run -d --name luc-analytics-backup -p "127.0.0.1:1:8000" -v x:/data luc-analytics >/dev/null
n="$(calls)"; install; rc=$?
expect "left-over backup container: exit 1" rc_is 1
expect "left-over backup container: no change" log_since_lacks "$n" '"(stop|rename|run)"'
docker rm -f luc-analytics-backup >/dev/null

# 8. The file in the folder is not the edition of latest.json (a release in progress): refused, no change.
publish luc-analytics:beta-3434343 amd64 mismatch
n="$(calls)"; install --no-backup; rc=$?
expect "edition mismatch: exit 1" rc_is 1
expect "edition mismatch: message" out_has "download folder changed during the download"
expect "edition mismatch: container unchanged" log_since_lacks "$n" '"(stop|rename|run)"'

# 9. Offline: --image-file with FILE.sha256 next to it (versioned name inside; only the hash counts).
publish luc-analytics:beta-4444444 amd64
cp "$t/www/amd64/luc-analytics-latest-amd64.tar.gz" "$t/work/luc-analytics-beta-4444444-amd64.tar.gz"
printf '%s  some-other-name.tar.gz\n' "$(cut -d' ' -f1 "$t/www/amd64/luc-analytics-latest-amd64.tar.gz.sha256")" \
    > "$t/work/luc-analytics-beta-4444444-amd64.tar.gz.sha256"
rm -f "$t/www/latest.json"
h="$(http_mark)"; install --image-file "$t/work/luc-analytics-beta-4444444-amd64.tar.gz" --no-backup; rc=$?
expect "offline image file: exit 0" rc_is 0
expect "offline image file: upgraded" out_has "upgraded to beta-4444444"
expect "offline image file: nothing downloaded" http_since_lacks "$h" "latest"
expect "offline image file: the local file is kept" test -f "$t/work/luc-analytics-beta-4444444-amd64.tar.gz"
install --image-file "$t/work/missing.tar.gz"; rc=$?
expect "offline image file: a missing file is refused" rc_is 1
v4="$(st 's["containers"]["luc-analytics"]["image"]')"

# 10. --prune-old: keep the current and the previous image, remove the older ones.
publish luc-analytics:beta-5555555 amd64
install --prune-old --no-backup; rc=$?
expect "prune: exit 0" rc_is 0
expect "prune: current + previous kept, older removed" eq \
    "$(st 'sorted(t for i in s["images"].values() for t in i["tags"] if "beta" in t)')" \
    '["luc-analytics:beta-4444444", "luc-analytics:beta-5555555"]'
expect "prune: the previous one is the one in use before" eq "$(st '"'"$v4"'" in s["images"]')" true
v5="$(st 's["containers"]["luc-analytics"]["image"]')"

# 11. --rollback: back to the previous image with the same settings; again = forward.
install --rollback --no-backup; rc=$?
expect "rollback: exit 0" rc_is 0
expect "rollback: message" out_has "back on beta-4444444"
expect "rollback: the opened link has the key, no welcome=1" open_line_is "http://localhost:$port/?access_key=fakekey-0123456789abcdef"
expect "rollback: previous image runs" eq "$(st 's["containers"]["luc-analytics"]["image"]')" "$v4"
expect "rollback: env key kept" eq "$(st 'any("my-own-key" in e for e in s["containers"]["luc-analytics"]["env"])')" true
expect "rollback: previous is now the newer image" eq "$(st '"luc-analytics:previous" in s["images"]["'"$v5"'"]["tags"]')" true
install --rollback --no-backup; rc=$?
expect "rollback twice: forward again" eq "$(st 's["containers"]["luc-analytics"]["image"]')" "$v5"
docker image rm luc-analytics:previous >/dev/null
n="$(calls)"; install --rollback; rc=$?
expect "rollback without a previous image: exit 1" rc_is 1
expect "rollback without a previous image: no change" log_since_lacks "$n" '"(stop|rename|run)"'

# 12. --force on the same edition downloads again and makes the container again.
h="$(http_mark)"; install --force --no-backup; rc=$?
expect "force: exit 0" rc_is 0
expect "force: same edition made again" out_has "beta-5555555 runs in a new container"
expect "force: downloaded again" eq "$(tail -n +"$((h + 1))" "$t/http.out" | grep -c 'tar.gz HTTP')" 1
expect "force: the same image is not tagged previous" eq "$(st '"luc-analytics:previous" in s["images"]["'"$v5"'"]["tags"]')" false

# 13. Architecture: the Docker engine runs arm64 -> the arm64 file; a wrong-arch image is refused.
publish luc-analytics:beta-6666666 arm64
FAKE_DOCKER_ARCH=arm64 install --no-backup; rc=$?
expect "arch: engine arm64: exit 0" rc_is 0
expect "arch: engine arm64: arm64 download" out_has "/arm64/luc-analytics-latest-arm64.tar.gz"
publish luc-analytics:beta-7777777 amd64
install --arch arm64 --image-file "$t/www/amd64/luc-analytics-latest-amd64.tar.gz"; rc=$?
expect "arch: amd64 image for arm64 refused" rc_is 1
expect "arch: message" out_has "image is for amd64"

# 14. Shortcut switches: --no-shortcut writes none; with no readable key the bare URL opens and no shortcut is written.
rm -f "$sc"; mkdir -p "$t/home/Desktop"
install --force --no-backup --no-shortcut; rc=$?
expect "no-shortcut: exit 0" rc_is 0
expect "no-shortcut: link still printed with the key" open_line_is "http://localhost:$port/?access_key=fakekey-0123456789abcdef"
expect "no-shortcut: nothing written" test ! -e "$sc"
FAKE_NO_KEY=1 install --force --no-backup; rc=$?
expect "no key: exit 0" rc_is 0
expect "no key: the bare URL opens" open_line_is "http://localhost:$port/"
expect "no key: says where to find the key" out_has "docker logs luc-analytics"
expect "no key: no shortcut written" test ! -e "$sc"
expect "no key: says why" out_has "No shortcut written"
install --force --no-backup; rc=$?
expect "shortcut after a keyed run: applications entry" test -f "$sc"
expect "shortcut after a keyed run: desktop copy, mode 600" mode_600 "$t/home/Desktop/luc-analytics.desktop"
expect "shortcut after a keyed run: private-link notice" out_has "Keep it private"
expect "shortcut after a keyed run: closing applications-menu line" out_has "shortcut is in your applications menu"

# 15. A shortcut that cannot be written: one closing line for one or no write, no root skip.
fails() { grep -c "Could not write the shortcut" "$t/out" || true; }
expect "shortcut all written: no write failed" eq "$(fails)" 0
rm -f "$t/home/Desktop/luc-analytics.desktop"
mkdir -p "$t/home/Desktop/luc-analytics.desktop"
install --force --no-backup; rc=$?
expect "shortcut one written: exit 0" rc_is 0
expect "shortcut one written: one write failed" eq "$(fails)" 1
expect "shortcut one written: the written file is named" out_has "Shortcut written: $sc"
expect "shortcut one written: the replacement line names it" out_has "shortcut is written to $sc only"
expect "shortcut one written: not the all-written line" out_lacks "shortcut is in your applications menu"
expect "shortcut one written: not the none-written line" out_lacks "Could not create the shortcut"
rm -f "$sc"
mkdir -p "$sc"
install --force --no-backup; rc=$?
expect "shortcut none written: exit 0" rc_is 0
expect "shortcut none written: both writes failed" eq "$(fails)" 2
expect "shortcut none written: no write reported" out_lacks "Shortcut written"
expect "shortcut none written: no one-written line" out_lacks "shortcut is written to"
expect "shortcut none written: no all-written line" out_lacks "shortcut is in your applications menu"
expect "shortcut none written: the none-written line" out_has "Could not create the shortcut"
rmdir "$sc" "$t/home/Desktop/luc-analytics.desktop"

echo "passed=$passed failed=$failed"
[ "$failed" -eq 0 ]
