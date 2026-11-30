"""Rebuild the small frozen CSV from pinned DNCP archive files."""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import re
import unicodedata
import zipfile
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile

from .data import (
    CATEGORIES_FILENAME,
    TENDER_FIELDS,
    TENDERS_FILENAME,
    Category,
    DataError,
    read_categories,
    read_manifest,
    sha256_file,
    validate_date,
)
from .fetch import resolve_archive


OCDS_PLAN = re.compile(r"ocds-03ad3f-([0-9]{6})-[0-9]+")
PLAN_ID = re.compile(r"[0-9]{6}")
SOURCE_FIELDS = {
    "planning_id": "compiledRelease/planning/identifier",
    "ocid": "Open Contracting ID",
    "published_at": "compiledRelease/tender/datePublished",
    "compiled_at": "compiledRelease/date",
    "title": "compiledRelease/tender/title",
    "detail": "compiledRelease/tender/mainProcurementCategoryDetails",
}
TYPE_PREFIXES = frozenset(
    {"Bienes", "Servicios", "Obras", "Consultoria", "Locación Inmuebles",
     "Locación Muebles", "Tierras", "Inmuebles", "Arrendamiento"}
)


@dataclass(frozen=True)
class SourceTender:
    planning_id: str
    ocid: str
    published_at: str
    compiled_at: str
    title: str
    detail: str

    @property
    def order(self) -> tuple[str, str, str]:
        return self.published_at, self.compiled_at, self.ocid


def process_key(planning_id: str, ocid: str) -> str:
    match = OCDS_PLAN.fullmatch(ocid)
    derived_plan = match.group(1) if match else ""
    if not ocid or (planning_id and not PLAN_ID.fullmatch(planning_id)):
        raise DataError("Expected a source OCID and, when populated, a six-digit planning identifier")
    if derived_plan and planning_id and derived_plan != planning_id:
        raise DataError(f"Planning identifier disagrees with the OCID: {ocid}")
    group = planning_id or derived_plan
    return f"pac:{group}" if group else f"ocid:{ocid}"


def normalized_label(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def category_lookup(categories: dict[str, Category]) -> dict[str, str]:
    by_name = {normalized_label(category.source_label): category.code for category in categories.values()}
    if len(by_name) != len(categories):
        raise DataError("Two category codes have the same normalized label")
    return by_name


def category_code(detail: str, by_name: dict[str, str]) -> str:
    direct = by_name.get(normalized_label(detail))
    if direct is not None:
        return direct
    prefix, separator, label = detail.partition(" - ")
    return by_name.get(normalized_label(label), "") if separator and prefix in TYPE_PREFIXES else ""


def read_source_archive(path: Path, source: dict) -> list[SourceTender]:
    with zipfile.ZipFile(path) as archive:
        member = archive.read("records.csv")
        publisher_hash = archive.read("records.sha").decode("ascii").strip()
    actual_hash = hashlib.sha256(member).hexdigest()
    if publisher_hash != actual_hash or actual_hash != source["records_sha256"]:
        raise DataError(f"{path}: records.csv fails the source member SHA-256 check")

    records = []
    with io.TextIOWrapper(io.BytesIO(member), encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        if not set(SOURCE_FIELDS.values()) <= set(reader.fieldnames or ()):
            raise DataError(f"{path}: records.csv is missing required columns")
        for row in reader:
            if None in row or any(row[field] is None for field in SOURCE_FIELDS.values()):
                raise DataError(f"{path}:{reader.line_num}: incomplete records.csv row")
            records.append(SourceTender(**{key: row[field].strip() for key, field in SOURCE_FIELDS.items()}))
    if len(records) != source["records_rows"]:
        raise DataError(f"{path}: records.csv row count differs from the manifest")
    return records


def prepare_tenders(records: list[SourceTender], categories: dict[str, Category], *, start: str, stop: str) -> bytes:
    validate_date(start, "start")
    validate_date(stop, "stop")
    if start >= stop:
        raise DataError("start must be earlier than stop")
    first: dict[str, SourceTender] = {}
    for record in records:
        if not record.published_at or not record.title:
            continue
        key = process_key(record.planning_id, record.ocid)
        validate_date(record.published_at[:10], record.ocid)
        validate_date(record.compiled_at[:10], record.ocid)
        if key not in first or record.order < first[key].order:
            first[key] = record

    by_name = category_lookup(categories)
    window = {
        key: tender for key, tender in first.items() if start <= tender.published_at[:10] < stop
    }
    with io.StringIO(newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(TENDER_FIELDS)
        for key, tender in sorted(window.items(), key=lambda entry: (entry[1].published_at, entry[0])):
            writer.writerow((key, tender.published_at[:10], tender.compiled_at[:10], tender.title,
                             category_code(tender.detail, by_name)))
        return stream.getvalue().encode("utf-8")


def reconstruct_snapshot(data_dir: Path, cache_dir: Path, output: Path, *, allow_download: bool = False) -> str:
    manifest = read_manifest(data_dir)
    category_path = data_dir / CATEGORIES_FILENAME
    if sha256_file(category_path) != manifest["derived"][CATEGORIES_FILENAME]["sha256"]:
        raise DataError(f"{category_path}: differs from the frozen category mapping")
    categories = read_categories(category_path)
    if output.resolve() == (data_dir / TENDERS_FILENAME).resolve():
        raise DataError("Choose a separate output path for the reconstructed dataset")

    records: list[SourceTender] = []
    for source in manifest["source"]["archives"]:
        archive = resolve_archive(source, cache_dir, allow_download=allow_download)
        records.extend(read_source_archive(archive, source))
    payload = prepare_tenders(records, categories, **manifest["publication_window"])
    digest = hashlib.sha256(payload).hexdigest()
    if digest != manifest["derived"][TENDERS_FILENAME]["csv_sha256"]:
        raise DataError(f"Reconstructed CSV does not match the pinned SHA-256: {digest}")

    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = NamedTemporaryFile(dir=output.parent, suffix=".part", delete=False)
    partial = Path(temporary.name)
    try:
        with temporary:
            with gzip.GzipFile(filename="", mode="wb", fileobj=temporary, mtime=0) as compressed:
                compressed.write(payload)
        partial.replace(output)
    finally:
        partial.unlink(missing_ok=True)
    return digest


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("--cache-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--download", action="store_true", help="Download missing archives and require the pinned hashes.")
    args = parser.parse_args(argv)
    try:
        digest = reconstruct_snapshot(args.data_dir, args.cache_dir, args.output, allow_download=args.download)
    except (DataError, OSError, csv.Error, zipfile.BadZipFile, KeyError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    print(f"Rebuilt {args.output}. Uncompressed CSV SHA-256 {digest}")


if __name__ == "__main__":
    main()
