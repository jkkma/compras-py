"""Read and verify the frozen, source-derived procurement snapshot."""

from __future__ import annotations

import csv
import gzip
import hashlib
import json
import re
from collections import Counter
from dataclasses import dataclass
from datetime import date as calendar_date
from pathlib import Path
import unicodedata


TENDERS_FILENAME = "tenders.csv.gz"
CATEGORIES_FILENAME = "categories.csv"
MANIFEST_FILENAME = "manifest.json"
TENDER_FIELDS = ("group_id", "date", "release_date", "title", "code")
CATEGORY_FIELDS = ("code", "source_label", "label_en", "regime")
CATEGORY_CODES = {"legacy": re.compile(r"[1-9][0-9]?"), "modern": re.compile(r"[0-9]{8}")}


class DataError(ValueError):
    """The source or derived snapshot failed validation."""


@dataclass(frozen=True)
class Tender:
    group_id: str
    date: str
    release_date: str
    title: str
    code: str


@dataclass(frozen=True)
class Category:
    code: str
    source_label: str
    label_en: str
    regime: str


def validate_date(value: str | None, context: str) -> None:
    try:
        parsed = calendar_date.fromisoformat(value) if value else None
    except ValueError:
        parsed = None
    if parsed is None or parsed.isoformat() != value:
        raise DataError(f"{context}: expected a date in YYYY-MM-DD format")


def title_key(title: str) -> str:
    """Return a year- and accent-folded token key for grouping duplicate titles."""
    normalized = unicodedata.normalize("NFKD", title).casefold()
    normalized = "".join(character for character in normalized if not unicodedata.combining(character))
    without_year = re.sub(r"\b20\d{2}\b", " ", normalized)
    return " ".join(re.findall(r"\w+", without_year))


def read_tenders(path: Path, *, start: str, stop: str) -> list[Tender]:
    """Read the half-open publication window, validating payload fields only within it."""
    validate_date(start, "start")
    validate_date(stop, "stop")
    if start >= stop:
        raise DataError("start must be earlier than stop")

    open_csv = gzip.open if path.suffix == ".gz" else Path.open
    tenders: dict[str, Tender] = {}
    with open_csv(path, "rt", encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        if tuple(reader.fieldnames or ()) != TENDER_FIELDS:
            raise DataError(f"{path}: unexpected tender CSV header")
        for row in reader:
            context = f"{path}:{reader.line_num}"
            publication = row["date"]
            validate_date(publication, context)
            if not start <= publication < stop:
                continue

            if None in row or any(row[field] is None for field in TENDER_FIELDS):
                raise DataError(f"{context}: unexpected number of tender fields")
            tender = Tender(**row)
            validate_date(tender.release_date, context)
            if tender.release_date < tender.date:
                raise DataError(f"{context}: release precedes publication")
            if not tender.group_id.strip() or not tender.title.strip():
                raise DataError(f"{context}: empty process identifier or title")
            if tender.code and not any(code.fullmatch(tender.code) for code in CATEGORY_CODES.values()):
                raise DataError(f"{context}: invalid category code")
            if tender.group_id in tenders:
                raise DataError(f"{context}: duplicate process identifier {tender.group_id}")
            tenders[tender.group_id] = tender
    return sorted(tenders.values(), key=lambda tender: (tender.date, tender.group_id))


def read_categories(path: Path) -> dict[str, Category]:
    categories: dict[str, Category] = {}
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        if tuple(reader.fieldnames or ()) != CATEGORY_FIELDS:
            raise DataError(f"{path}: unexpected category CSV header")
        for row in reader:
            context = f"{path}:{reader.line_num}"
            if None in row or any(row[field] is None for field in CATEGORY_FIELDS):
                raise DataError(f"{context}: unexpected number of category fields")
            category = Category(**row)
            code_pattern = CATEGORY_CODES.get(category.regime)
            if (
                code_pattern is None or not code_pattern.fullmatch(category.code)
                or not category.source_label.strip() or not category.label_en.strip()
            ):
                raise DataError(f"{context}: invalid category record")
            if category.code in categories:
                raise DataError(f"{context}: duplicate category code {category.code}")
            categories[category.code] = category
    return categories


def read_manifest(data_dir: Path) -> dict:
    path = data_dir / MANIFEST_FILENAME
    with path.open(encoding="utf-8") as stream:
        manifest = json.load(stream)
    if manifest.get("schema_version") != 1:
        raise DataError(f"{path}: unsupported snapshot manifest schema")
    return manifest


def sha256_file(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_pinned_file(path: Path, entry: dict) -> None:
    if path.stat().st_size != entry["size_bytes"] or sha256_file(path) != entry["sha256"]:
        raise DataError(f"{path}: differs from the pinned size or SHA-256 in the manifest")


def verify_frozen(data_dir: Path) -> dict[str, int]:
    """Verify both tracked data files, schema, code references and cohort counts."""
    manifest = read_manifest(data_dir)
    for filename in (CATEGORIES_FILENAME, TENDERS_FILENAME):
        path = data_dir / filename
        verify_pinned_file(path, manifest["derived"][filename])

    with gzip.open(data_dir / TENDERS_FILENAME, "rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if actual != manifest["derived"][TENDERS_FILENAME]["csv_sha256"]:
        raise DataError("Uncompressed tenders do not match the frozen snapshot manifest")

    categories = read_categories(data_dir / CATEGORIES_FILENAME)
    publication = manifest["publication_window"]
    tenders = read_tenders(data_dir / TENDERS_FILENAME, start=publication["start"], stop=publication["stop"])
    for filename, count in ((CATEGORIES_FILENAME, len(categories)), (TENDERS_FILENAME, len(tenders))):
        if count != manifest["derived"][filename]["rows"]:
            raise DataError(f"{filename}: row count differs from the manifest")
    if unknown := {tender.code for tender in tenders if tender.code and tender.code not in categories}:
        raise DataError(f"Frozen tenders refer to unknown categories: {', '.join(sorted(unknown))}")

    counts = {}
    for name, cohort in manifest["cohorts"].items():
        cohort_tenders = [tender for tender in tenders if cohort["start"] <= tender.date < cohort["stop"]]
        regimes = Counter(categories[tender.code].regime if tender.code else "unmapped" for tender in cohort_tenders)
        if len(cohort_tenders) != cohort["rows"] or dict(regimes) != cohort["regimes"]:
            raise DataError(f"{name}: cohort counts differ from the manifest")
        counts[name] = len(cohort_tenders)
    return counts
