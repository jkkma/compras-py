"""Resolve pinned DNCP archives from an explicit cache or download."""

from __future__ import annotations

from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import Request, urlopen

from .data import DataError, sha256_file


def _check_archive(path: Path, source: dict) -> None:
    expected_size = source["size_bytes"]
    expected_sha = source["sha256"]
    actual_size = path.stat().st_size
    actual_sha = sha256_file(path)
    if actual_size != expected_size or actual_sha != expected_sha:
        raise DataError(
            f"{source['filename']}: expected {expected_size} bytes and SHA-256 {expected_sha}. "
            f"Received {actual_size} bytes and {actual_sha}. Use the original pinned archive."
        )


def resolve_archive(source: dict, cache_dir: Path, *, allow_download: bool = False) -> Path:
    """Return a verified archive. Never replace a mismatched cache entry."""
    filename = source["filename"]
    if Path(filename).name != filename or not filename.endswith(".zip"):
        raise DataError(f"Invalid archive filename in manifest: {filename}")
    destination = cache_dir / filename
    if destination.is_file():
        _check_archive(destination, source)
        return destination
    if not allow_download:
        raise DataError(f"Archive missing: {destination}. Supply the pinned file or pass --download.")

    cache_dir.mkdir(parents=True, exist_ok=True)
    request = Request(source["url"], headers={"User-Agent": "compras-py/1 snapshot reconstruction"})
    temporary = NamedTemporaryFile(dir=cache_dir, suffix=".part", delete=False)
    partial = Path(temporary.name)
    try:
        with temporary:
            with urlopen(request, timeout=60) as response:
                size = 0
                while chunk := response.read(1024 * 1024):
                    size += len(chunk)
                    if size > source["size_bytes"]:
                        raise DataError(f"{filename}: download exceeds the pinned size. The upstream archive may have changed.")
                    temporary.write(chunk)
        _check_archive(partial, source)
        # Install the verified file only if another writer has left the path free.
        try:
            destination.hardlink_to(partial)
        except FileExistsError:
            _check_archive(destination, source)
    finally:
        partial.unlink(missing_ok=True)
    return destination
