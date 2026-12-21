# SPDX-License-Identifier: Apache-2.0

"""Secret store files: errors, master-key file handling and the encrypted per-provider files.

secretstore.py re-exports these names.
"""

from __future__ import annotations

import json
import os
import stat
import tempfile
import time
from pathlib import Path

from cryptography.fernet import Fernet

from app.core.credsources import CredentialResolutionError
from app.core.secretstore_providers import _provider_meta


class SecretStoreWriteError(Exception):
    """Persisting encrypted credential failed."""


class SecretStoreDecryptError(CredentialResolutionError):
    """Stored credential cannot be decrypted with the active key.

    This is the encrypted store's `could_not_look` answer (detail `key_unreadable`), and it keeps its
    own type because it is exactly one condition with one meaning: the ciphertext is there and the
    active key cannot read it. It is a `CredentialResolutionError`, so a consumer that only needs
    "this credential did not resolve" can catch the base, while a consumer that maps the store's
    failure to its own vocabulary keeps catching this type.
    """


def _try_read_existing_valid_key(key_path: Path) -> bytes | None:
    try:
        raw = key_path.read_bytes().strip()
    except FileNotFoundError:
        return None
    if not raw:
        return None
    try:
        Fernet(raw)
    except Exception:  # noqa: BLE001
        return None
    return raw


def _wait_for_existing_valid_key(key_path: Path, timeout_s: float = 5.0, sleep_s: float = 0.01) -> bytes:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        raw = _try_read_existing_valid_key(key_path)
        if raw is not None:
            return raw
        time.sleep(sleep_s)
    raise SecretStoreWriteError("failed to read a valid secret-store master key")


def _load_or_create_key(key_path: str) -> bytes:
    path = Path(key_path)
    path.parent.mkdir(parents=True, exist_ok=True)

    # Fast-path: already initialized.
    existing = _try_read_existing_valid_key(path)
    if existing is not None:
        return existing

    mode = stat.S_IRUSR | stat.S_IWUSR
    lock_path = path.parent / f".{path.name}.init.lock"

    lock_fd: int | None = None
    deadline = time.monotonic() + 5.0
    while lock_fd is None:
        try:
            lock_fd = os.open(lock_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
        except FileExistsError:
            # Another creator is in progress: adopt its key as soon as it lands.
            existing = _try_read_existing_valid_key(path)
            if existing is not None:
                return existing
            if time.monotonic() >= deadline:
                raise SecretStoreWriteError("timed out waiting for secret-store master key initialization")
            time.sleep(0.01)

    try:
        # Re-check after lock acquisition in case another process initialized before lock handoff.
        existing = _try_read_existing_valid_key(path)
        if existing is not None:
            return existing

        key = Fernet.generate_key()
        try:
            key_fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
        except FileExistsError:
            # Lost final create race; adopt on-disk key, never overwrite.
            return _wait_for_existing_valid_key(path)

        try:
            with os.fdopen(key_fd, "wb") as f:
                f.write(key)
                f.flush()
                os.fsync(f.fileno())
        except Exception as exc:  # noqa: BLE001
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
            raise SecretStoreWriteError("failed to initialize secret-store master key") from exc

        try:
            os.chmod(path, mode)
        except OSError:
            pass
        return key
    finally:
        if lock_fd is not None:
            try:
                os.close(lock_fd)
            except OSError:
                pass
        try:
            lock_path.unlink(missing_ok=True)
        except OSError:
            pass


def _app_tree() -> Path:
    """The application tree: the directory holding the `app` package (a checkout's root; /app in the image)."""
    return Path(__file__).resolve().parents[2]


def _is_within(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


def _beside_data(key_path: Path, cfg) -> bool:
    """True when the key file shares a state tree with the credential store: the key's directory is the store, an
    ancestor of it, or a sibling under the same (non-root) parent (e.g. /data/state/secret.key and /data/secrets.d)."""
    key_dir = key_path.resolve().parent
    store = Path(cfg.security.secret_store_dir).resolve()
    if _is_within(store, key_dir) or _is_within(key_dir, store):
        return True
    parent = key_dir.parent
    return parent != parent.parent and _is_within(store, parent)


def _supplied_key(raw: str, where: str) -> bytes:
    key = raw.strip().encode("utf-8")
    try:
        Fernet(key)
    except Exception:  # noqa: BLE001 — the message names WHERE, never the value
        raise SecretStoreWriteError(
            f"{where} is not a valid secret-store master key (expected a Fernet key: 32 url-safe base64 bytes)"
        ) from None
    return key


def _ensure_store_dir(cfg) -> Path:
    store_dir = Path(cfg.security.secret_store_dir)
    store_dir.mkdir(parents=True, exist_ok=True)
    return store_dir


def _provider_path(provider: str, cfg) -> Path:
    _provider_meta(provider)
    return Path(cfg.security.secret_store_dir) / f"{provider}.enc.json"


def _read_provider_ciphertext(provider: str, cfg) -> dict[str, object]:
    path = _provider_path(provider, cfg)
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return payload if isinstance(payload, dict) else {}


def _atomic_write_provider(provider: str, data: dict[str, object], cfg) -> None:
    store_dir = _ensure_store_dir(cfg)
    dest = _provider_path(provider, cfg)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{provider}.", suffix=".tmp", dir=str(store_dir))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, dest)
    except Exception as exc:  # noqa: BLE001
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise SecretStoreWriteError("failed to persist credential") from exc
