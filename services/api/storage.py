"""File storage for proof documents (POD, e-way bill, invoice photos).

Two backends, chosen at runtime so the same code path works everywhere:

- **Supabase Storage** (production): when ``SUPABASE_URL`` and a service key are
  set, upload the bytes to a private bucket and mint short-lived signed URLs for
  viewing. Uses only the stdlib ``urllib`` so no new runtime dependency is added.
- **Local filesystem** (dev / tests / offline): otherwise, write the bytes under
  ``uploads/`` and let the API stream them back. Tests import the app directly
  and never load ``.env`` (see CLAUDE.md), so they always take this path and the
  suite stays green without any Supabase configuration.

Access control is handled by the API: the bytes are only ever reachable through
the signature-gated ``GET .../file`` endpoint (or a short-lived Supabase signed
URL), and that link is only minted inside an authorised trip read.
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import uuid
from dataclasses import dataclass
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

SUPABASE_URL = (os.environ.get("SUPABASE_URL") or "").rstrip("/")
SUPABASE_KEY = (
    os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    or os.environ.get("SUPABASE_ANON_KEY")
    or ""
)
SUPABASE_BUCKET = os.environ.get("SUPABASE_DOCS_BUCKET", "proof-documents")

UPLOAD_DIR = (Path(__file__).resolve().parent / "uploads").resolve()

MAX_FILE_BYTES = 10 * 1024 * 1024  # 10 MB — proof photos are small.
_ALLOWED_MIME_PREFIXES = ("image/",)
_ALLOWED_MIME_EXACT = {"application/pdf"}


def use_supabase() -> bool:
    """True when Supabase Storage is configured; otherwise the local fallback runs."""
    return bool(SUPABASE_URL and SUPABASE_KEY)


def is_allowed_mime(mime: str | None) -> bool:
    mime = (mime or "").lower()
    return mime in _ALLOWED_MIME_EXACT or any(mime.startswith(p) for p in _ALLOWED_MIME_PREFIXES)


@dataclass
class StoredFile:
    path: str  # storage key: Supabase object path, or local path relative to UPLOAD_DIR
    name: str  # original filename (for download)
    mime: str
    size: int


def _slug(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (value or "").lower()).strip("-") or "doc"


def _ext_for(filename: str | None, mime: str) -> str:
    ext = Path(filename or "").suffix
    if ext:
        return ext
    return mimetypes.guess_extension(mime or "") or ".bin"


def store_document_file(
    trip_id: str,
    document_name: str,
    data: bytes,
    content_type: str | None,
    filename: str | None,
) -> StoredFile:
    """Persist ``data`` and return its storage reference. Raises RuntimeError on
    a Supabase upload failure so the caller can surface a 502."""
    mime = content_type or mimetypes.guess_type(filename or "")[0] or "application/octet-stream"
    key = f"{_slug(trip_id)}/{_slug(document_name)}-{uuid.uuid4().hex[:12]}{_ext_for(filename, mime)}"
    if use_supabase():
        _supabase_upload(key, data, mime)
    else:
        dest = UPLOAD_DIR / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    return StoredFile(path=key, name=(filename or Path(key).name), mime=mime, size=len(data))


def _supabase_upload(key: str, data: bytes, mime: str) -> None:
    url = f"{SUPABASE_URL}/storage/v1/object/{SUPABASE_BUCKET}/{key}"
    req = Request(
        url,
        data=data,
        method="POST",
        headers={
            "Authorization": f"Bearer {SUPABASE_KEY}",
            "Content-Type": mime,
            "x-upsert": "true",
        },
    )
    try:
        with urlopen(req, timeout=20) as resp:  # noqa: S310 (trusted SUPABASE_URL)
            resp.read()
    except HTTPError as exc:  # pragma: no cover - network path
        raise RuntimeError(f"Supabase upload failed ({exc.code}): {exc.read()[:200]!r}") from exc
    except URLError as exc:  # pragma: no cover - network path
        raise RuntimeError(f"Supabase upload failed: {exc}") from exc


def supabase_signed_url(key: str, expires_in: int = 3600) -> str | None:
    """A short-lived public URL for a stored object (Supabase mode only)."""
    url = f"{SUPABASE_URL}/storage/v1/object/sign/{SUPABASE_BUCKET}/{key}"
    body = json.dumps({"expiresIn": expires_in}).encode("utf-8")
    req = Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {SUPABASE_KEY}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urlopen(req, timeout=20) as resp:  # noqa: S310
            payload = json.loads(resp.read())
    except (HTTPError, URLError, ValueError):  # pragma: no cover - network path
        return None
    signed = payload.get("signedURL") or payload.get("signedUrl")
    return f"{SUPABASE_URL}/storage/v1{signed}" if signed else None


def read_local_file(key: str) -> bytes | None:
    """Read a fallback-stored file, refusing any path that escapes UPLOAD_DIR."""
    path = (UPLOAD_DIR / key).resolve()
    if not str(path).startswith(str(UPLOAD_DIR) + os.sep):
        return None
    if not path.is_file():
        return None
    return path.read_bytes()


def _supabase_download(key: str) -> bytes | None:  # pragma: no cover - network path
    url = f"{SUPABASE_URL}/storage/v1/object/{SUPABASE_BUCKET}/{key}"
    req = Request(url, headers={"Authorization": f"Bearer {SUPABASE_KEY}"})
    try:
        with urlopen(req, timeout=20) as resp:  # noqa: S310 (trusted SUPABASE_URL)
            return resp.read()
    except (HTTPError, URLError):
        return None


def read_file_bytes(key: str) -> bytes | None:
    """Read a stored file's bytes regardless of backend (for inlining into the
    self-contained proof pack). Supabase mode downloads via the service key; local
    mode reads from disk."""
    if use_supabase():
        return _supabase_download(key)
    return read_local_file(key)
