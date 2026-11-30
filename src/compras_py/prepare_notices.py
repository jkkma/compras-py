"""Build the site's examples of official DNCP tender notices from the pinned archives."""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import re
import unicodedata
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
from tempfile import NamedTemporaryFile

from .data import (
    CATEGORIES_FILENAME,
    TENDERS_FILENAME,
    DataError,
    Tender,
    read_categories,
    read_manifest,
    read_tenders,
    verify_pinned_file,
)
from .fetch import resolve_archive
from .prepare import OCDS_PLAN, SOURCE_FIELDS, category_code, category_lookup, process_key


TENDER_ID = "compiledRelease/tender/id"
UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
NOTICE_URL = "https://www.contrataciones.gov.py/licitaciones/convocatoria/{}.html"
REISSUE_TITLE = re.compile(
    r"\b(?:(?:segund[oa]|tercer[oa]?|cuart[oa]|quint[oa]|sext[oa]|septim[oa]|"
    r"[2-9](?:d[oa]|er|r[oa]|t[oa]|m[oa]|o|a)?) (?:llamado|convocatoria)|re ?llamado)\b"
)
COMMON_WORDS = frozenset({
    "para", "compra", "adquisicion", "contratacion", "servicio", "servicios",
    "llamado", "licitacion", "referendum", "segundo", "tercer", "provision", "suministro",
})


def title_words(title: str) -> list[str]:
    decomposed = unicodedata.normalize("NFKD", title.casefold())
    unfolded = "".join(letter for letter in decomposed if not unicodedata.combining(letter))
    return re.findall(r"[^\W_]+", unfolded)


def collect_notices(
    path: Path,
    expected_rows: int,
    tenders: dict[str, Tender],
    codes_by_label: dict[str, str],
    matches: dict[str, tuple[tuple[str, str, str], dict[str, str]]],
) -> None:
    """Match archive records to the exact titled and categorized rows in the snapshot."""
    required = set(SOURCE_FIELDS.values()) | {TENDER_ID}
    with zipfile.ZipFile(path) as archive, archive.open("records.csv") as member:
        with io.TextIOWrapper(member, encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream, strict=True)
            if not required <= set(reader.fieldnames or ()):
                raise DataError(f"{path}: records.csv is missing tender notice columns")
            row_count = 0
            for row_count, row in enumerate(reader, 1):
                if None in row or any(row[field] is None for field in required):
                    raise DataError(f"{path}:{reader.line_num}: incomplete records.csv row")
                ocid = row[SOURCE_FIELDS["ocid"]].strip()
                if OCDS_PLAN.fullmatch(ocid) is None:
                    continue
                key = process_key(row[SOURCE_FIELDS["planning_id"]].strip(), ocid)
                frozen = tenders.get(key)
                if frozen is None:
                    continue

                published_at = row[SOURCE_FIELDS["published_at"]].strip()
                compiled_at = row[SOURCE_FIELDS["compiled_at"]].strip()
                if (
                    published_at[:10] != frozen.date
                    or compiled_at[:10] != frozen.release_date
                    or row[SOURCE_FIELDS["title"]].strip() != frozen.title
                    or category_code(row[SOURCE_FIELDS["detail"]].strip(), codes_by_label) != frozen.code
                ):
                    continue

                tender_id = row[TENDER_ID].strip()
                order = published_at, compiled_at, ocid
                if key not in matches or order < matches[key][0]:
                    matches[key] = (order, {
                        "id": key.removeprefix("pac:"),
                        "category_id": frozen.code,
                        "title": frozen.title,
                        "url": NOTICE_URL.format(tender_id) if UUID.fullmatch(tender_id) else "",
                        "published_on": frozen.date,
                    })
            if row_count != expected_rows:
                raise DataError(f"{path}: records.csv row count differs from the manifest")


def sample_notices(
    candidates: list[dict[str, str]], excluded_ids: set[str], limit: int
) -> list[dict[str, str]]:
    """Keep representative titles, favoring recurring terms and a range of subjects."""
    newest_first = sorted(candidates, key=lambda row: (row["published_on"], row["id"]), reverse=True)
    titles = set()
    words_by_id = {}
    pending = []
    for row in newest_first:
        words = title_words(row["title"])
        title = " ".join(words)
        # For a reissue, the archived tender ID can still point to the original call.
        if REISSUE_TITLE.search(title) or title in titles:
            continue
        titles.add(title)
        pending.append(row)
        words_by_id[row["id"]] = {word for word in words if len(word) > 2 and word.isalpha()} - COMMON_WORDS

    frequency = Counter(word for words in words_by_id.values() for word in words)
    selected_frequency: Counter[str] = Counter()
    selected = []

    def coverage_score(row: dict[str, str]) -> int:
        words = words_by_id[row["id"]]
        weighted = sum(100 * min(frequency[word], 20) // (selected_frequency[word] + 1) ** 2 for word in words)
        return weighted // max(1, len(words))

    while pending and len(selected) < limit:
        row = max(pending, key=coverage_score)
        pending.remove(row)
        selected_frequency.update(words_by_id[row["id"]])
        # Preserve ranking through excluded rows so a portal discrepancy only replaces one example.
        if row["id"] not in excluded_ids:
            selected.append(row)

    return selected


def build_index(data_dir: Path, cache_dir: Path, *, allow_download: bool = False) -> bytes:
    manifest = read_manifest(data_dir)
    index = manifest["notice_index"]
    for filename in (TENDERS_FILENAME, CATEGORIES_FILENAME):
        verify_pinned_file(data_dir / filename, manifest["derived"][filename])

    model_entry = manifest["evaluation"]["model"]
    model_path = data_dir.parent / model_entry["path"]
    verify_pinned_file(model_path, model_entry)
    with gzip.open(model_path, "rt", encoding="utf-8") as model_stream:
        category_ids = {category["code"] for category in json.load(model_stream)["categories"]}

    categories = read_categories(data_dir / CATEGORIES_FILENAME)
    codes_by_label = category_lookup(categories)
    tenders = {
        tender.group_id: tender
        for tender in read_tenders(data_dir / TENDERS_FILENAME, **manifest["publication_window"])
        if tender.group_id.startswith("pac:") and tender.code in category_ids
    }
    source = manifest["source"]
    matches = {}
    for entry in source["archives"]:
        path = resolve_archive(entry, cache_dir, allow_download=allow_download)
        collect_notices(path, entry["records_rows"], tenders, codes_by_label, matches)

    candidates = defaultdict(list)
    for _, row in matches.values():
        if row["url"]:
            candidates[row["category_id"]].append(row)
    excluded_ids = set(index["excluded_notices"])
    samples = {
        code: sample_notices(candidates[code], excluded_ids, index["max_rows_per_category"])
        for code in sorted(category_ids)
    }
    if missing := [code for code, notices in samples.items() if not notices]:
        raise DataError(f"Could not find publishable DNCP notices for: {', '.join(missing)}")
    notices = [row for sample in samples.values() for row in sample]
    if len({row["url"] for row in notices}) != len(notices):
        raise DataError("The same public DNCP notice is linked from multiple records")
    payload = (json.dumps({
        "schema_version": index["schema_version"],
        "source": {field: source[field] for field in ("publisher", "license", "archive_index", "snapshot_date")},
        "notices": notices,
    }, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    if len(payload) != index["size_bytes"] or hashlib.sha256(payload).hexdigest() != index["sha256"]:
        raise DataError(f"{index['path']}: rebuilt index differs from the pinned size or SHA-256 in the manifest")
    return payload


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("--cache-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("site/assets/tender-notices.json"))
    parser.add_argument("--download", action="store_true", help="Download missing archives and require the pinned hashes.")
    args = parser.parse_args(argv)
    try:
        payload = build_index(args.data_dir, args.cache_dir, allow_download=args.download)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        temporary = NamedTemporaryFile(dir=args.output.parent, suffix=".part", delete=False)
        partial = Path(temporary.name)
        try:
            with temporary:
                temporary.write(payload)
            partial.chmod(0o644)
            partial.replace(args.output)
        finally:
            partial.unlink(missing_ok=True)
    except (DataError, OSError, csv.Error, zipfile.BadZipFile, KeyError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    print(f"Rebuilt {args.output}. SHA-256 {hashlib.sha256(payload).hexdigest()}")


if __name__ == "__main__":
    main()
