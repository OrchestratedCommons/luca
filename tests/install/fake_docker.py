# SPDX-License-Identifier: Apache-2.0
"""A fake `docker` for the install-script tests (scripts/install-luca.sh and .ps1).

State is a JSON file ($FAKE_DOCKER_STATE); each call is logged as one JSON line to $FAKE_DOCKER_STATE.log.
An "image file" is a text file `fake-image <tag> <arch>`. A running container from a healthy image
creates $FAKE_HTTP_ROOT/api/health, so the local http server answers /api/health with 200 exactly while
such a container runs. Tags listed in $FAKE_UNHEALTHY (space separated) never become healthy.
Only the commands and --format templates the install scripts use are implemented.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
from pathlib import Path

STATE = Path(os.environ["FAKE_DOCKER_STATE"])
HTTP_ROOT = Path(os.environ["FAKE_HTTP_ROOT"])
KEY = "fakekey-0123456789abcdef"


def load() -> dict:
    if STATE.exists():
        return json.loads(STATE.read_text())
    return {"images": {}, "containers": {}, "volumes": []}


def save(s: dict) -> None:
    STATE.write_text(json.dumps(s, indent=1))


def fail(msg: str, rc: int = 1) -> None:
    sys.stderr.write(msg + "\n")
    sys.exit(rc)


def norm(tag: str) -> str:
    return tag if ":" in tag.split("/")[-1] else tag + ":latest"


def find_image(s: dict, ref: str) -> str | None:
    if ref in s["images"]:
        return ref
    for iid, img in s["images"].items():
        if norm(ref) in img["tags"] or iid.split(":")[-1].startswith(ref.split(":")[-1]) and len(ref) >= 12:
            return iid
    return None


def set_health(s: dict) -> None:
    healthy = any(
        c["running"] and not any(t in os.environ.get("FAKE_UNHEALTHY", "").split() for t in s["images"][c["image"]]["tags"])
        for c in s["containers"].values()
    )
    marker = HTTP_ROOT / "api" / "health"
    if healthy:
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text('{"status":"ok"}')
    elif marker.exists():
        marker.unlink()


def take_format(args: list[str]) -> tuple[str | None, list[str]]:
    fmt, rest, i = None, [], 0
    while i < len(args):
        if args[i] in ("--format", "-f"):
            fmt = args[i + 1]
            i += 2
        else:
            rest.append(args[i])
            i += 1
    return fmt, rest


def image_inspect(s: dict, args: list[str]) -> None:
    fmt, rest = take_format(args)
    iid = find_image(s, rest[0])
    if iid is None:
        fail(f"Error: No such image: {rest[0]}")
    img = s["images"][iid]
    if fmt is None:
        print(json.dumps([{"Id": iid, "RepoTags": img["tags"], "Architecture": img["arch"], "Config": {"Env": img["env"]}}]))
    elif fmt == "{{.Id}}":
        print(iid)
    elif fmt == "{{.Architecture}}":
        print(img["arch"])
    elif "Config.Env" in fmt:
        print("\n".join(img["env"]))
    elif "RepoTags" in fmt:
        print("\n".join(img["tags"]))
    else:
        fail(f"fake docker: unknown image format {fmt}", 99)


def container_json(c: dict) -> dict:
    return {
        "Name": "/" + c["name"],
        "Image": c["image"],
        "State": {"Running": c["running"]},
        "Config": {"Env": c["env"]},
        "HostConfig": {
            "PortBindings": {"8000/tcp": [{"HostIp": c["ip"], "HostPort": c["port"]}]},
            "RestartPolicy": {"Name": c["restart"].split(":")[0] or "no",
                              "MaximumRetryCount": int(c["restart"].split(":")[1]) if ":" in c["restart"] else 0},
        },
        "Mounts": [{"Type": "volume", "Name": c["volume"], "Source": "/var/lib/docker/volumes/x", "Destination": "/data"}],
    }


def container_inspect(s: dict, args: list[str]) -> None:
    fmt, rest = take_format(args)
    c = s["containers"].get(rest[0])
    if c is None:
        fail(f"Error: No such container: {rest[0]}")
    if fmt is None:
        print(json.dumps([container_json(c)]))
    elif fmt == "{{.Image}}":
        print(c["image"])
    elif "PortBindings" in fmt:
        print(f"{c['ip']} {c['port']}" if "HostIp" in fmt else c["port"])  # the template names what it prints
    elif "Mounts" in fmt:
        print(f"volume|{c['volume']}|/var/lib/docker/volumes/x")
    elif "RestartPolicy" in fmt:
        print(c["restart"] or "no")
    elif "Config.Env" in fmt:
        print("\n".join(c["env"]))
    elif "State.Running" in fmt:
        print("true" if c["running"] else "false")
    else:
        fail(f"fake docker: unknown container format {fmt}", 99)


def run(s: dict, args: list[str]) -> None:
    opts = {"rm": False, "name": "", "restart": "", "env": [], "p": "", "v": [], "entrypoint": "", "user": ""}
    i = 0
    while i < len(args) and args[i].startswith("-"):
        a = args[i]
        if a in ("-d", "--rm"):
            opts["rm"] = opts["rm"] or a == "--rm"
            i += 1
            continue
        val = args[i + 1]
        if a == "--name":
            opts["name"] = val
        elif a == "--restart":
            opts["restart"] = val
        elif a == "-e":
            opts["env"].append(val if "=" in val else f"{val}={os.environ.get(val, '')}")
        elif a == "--env-file":
            opts["env"] += [ln for ln in Path(val).read_text(encoding="utf-8").splitlines() if ln.strip()]
        elif a == "-p":
            opts["p"] = val
        elif a == "-v":
            opts["v"].append(val)
        elif a == "--entrypoint":
            opts["entrypoint"] = val
        elif a == "--user":
            opts["user"] = val
        else:
            fail(f"fake docker: unknown run flag {a}", 99)
        i += 2
    image, cmd = args[i], args[i + 1:]
    iid = find_image(s, image)
    if iid is None:
        fail(f"Unable to find image '{image}' locally")
    if opts["entrypoint"] == "tar":  # the backup of the docs
        if os.environ.get("FAKE_BACKUP_FAIL"):
            fail("tar: write error")
        host = next(v.rsplit(":/backup", 1)[0] for v in opts["v"] if v.endswith(":/backup"))
        Path(host, cmd[cmd.index("-czf") + 1].split("/backup/")[1]).write_text("fake backup")
        return
    if opts["name"] in s["containers"]:
        fail(f'docker: Error response from daemon: Conflict. The container name "/{opts["name"]}" is already in use.')
    parts = opts["p"].split(":")
    ip, port = (parts[0], parts[1]) if len(parts) == 3 else ("", parts[0])
    vol = opts["v"][0].rsplit(":/data", 1)[0]
    if vol not in s["volumes"]:
        s["volumes"].append(vol)
    s["containers"][opts["name"]] = {
        "name": opts["name"], "image": iid, "env": s["images"][iid]["env"] + opts["env"], "ip": ip, "port": port,
        "volume": vol, "restart": opts["restart"], "running": True,
    }
    set_health(s)
    print("f" * 64)


def main() -> None:
    argv = sys.argv[1:]
    with open(str(STATE) + ".log", "a", encoding="utf-8") as log:
        log.write(json.dumps(argv) + "\n")
    if os.environ.get("FAKE_DOCKER_DOWN"):
        fail("Cannot connect to the Docker daemon. Is the docker daemon running?")
    s = load()
    cmd, args = argv[0], argv[1:]
    if cmd == "version":
        print(os.environ.get("FAKE_DOCKER_ARCH", "amd64"))
    elif cmd == "load":
        data = Path(args[args.index("-i") + 1]).read_bytes()
        _, tag, arch = data.decode().split()
        iid = "sha256:" + hashlib.sha256(data).hexdigest()
        for img in s["images"].values():
            if tag in img["tags"]:
                img["tags"].remove(tag)
        img = s["images"].setdefault(iid, {"tags": [], "arch": arch, "env": [
            "PATH=/usr/local/bin:/usr/bin", "LUC_ANALYTICS_CONFIG=/data/config.yaml",
            "LUC_ANALYTICS_STATE_DIR=/data/state", f"LUC_ANALYTICS_BUILD_COMMIT={tag.split('-')[-1]}"]})
        img["tags"].append(tag)
        print(f"Loaded image: {tag}")
    elif cmd == "tag":
        src = find_image(s, args[0])
        if src is None:
            fail(f"Error: No such image: {args[0]}")
        dst = norm(args[1])
        for img in s["images"].values():
            if dst in img["tags"]:
                img["tags"].remove(dst)
        s["images"][src]["tags"].append(dst)
    elif cmd == "image" and args[0] == "inspect":
        image_inspect(s, args[1:])
    elif cmd == "image" and args[0] == "ls":
        fmt, rest = take_format(args[1:])
        repo = [a for a in rest if not a.startswith("-")][0]
        for iid, img in s["images"].items():
            for t in img["tags"]:
                if t.startswith(repo + ":"):
                    print(f"{t} {iid}")
    elif cmd == "image" and args[0] == "rm":
        ref = norm(args[1])
        iid = find_image(s, ref)
        if iid is None:
            fail(f"Error: No such image: {args[1]}")
        img = s["images"][iid]
        if len(img["tags"]) == 1 and any(c["image"] == iid for c in s["containers"].values()):
            fail("Error response from daemon: conflict: unable to remove repository reference (must force)")
        img["tags"].remove(ref)
        if not img["tags"]:
            del s["images"][iid]
    elif cmd == "container" and args[0] == "inspect":
        container_inspect(s, args[1:])
    elif cmd == "run":
        run(s, args)
    elif cmd in ("stop", "start"):
        c = s["containers"].get(args[0]) or fail(f"Error: No such container: {args[0]}")
        c["running"] = cmd == "start"
        set_health(s)
    elif cmd == "rename":
        c = s["containers"].pop(args[0], None) or fail(f"Error: No such container: {args[0]}")
        if args[1] in s["containers"]:
            fail("Error: name in use")
        c["name"] = args[1]
        s["containers"][args[1]] = c
    elif cmd == "rm":
        force = args[0] == "-f"
        name = args[-1]
        c = s["containers"].get(name) or fail(f"Error: No such container: {name}")
        if c["running"] and not force:
            fail("Error: cannot remove a running container")
        del s["containers"][name]
        set_health(s)
    elif cmd == "logs":
        print("fake log: serve: started")
    elif cmd == "exec":
        if args[1:] != ["cat", "/data/state/access-key"]:
            fail(f"fake docker: unknown exec {args}", 99)
        if os.environ.get("FAKE_NO_KEY"):
            fail("cat: /data/state/access-key: No such file or directory")
        print(KEY)
    else:
        fail(f"fake docker: unknown command {argv}", 99)
    save(s)


if __name__ == "__main__":
    main()
