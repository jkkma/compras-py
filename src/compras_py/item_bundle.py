"""Reconstruct the four development inputs from local, pinned DNCP archives."""

from __future__ import annotations

import argparse
import csv
import gzip
import io
import json
import unicodedata
import zipfile
from collections import Counter, defaultdict
from contextlib import ExitStack
from itertools import islice
from pathlib import Path
from tempfile import TemporaryDirectory

from .data import (DataError, Tender, read_categories, read_manifest, sha256_file, verify_pinned_file)
from .prepare import category_code, category_lookup, process_key
from .item_prepare import SOURCE_SHA256, read_tender_rows, verify_bundle

START = "2025-01-01"
STOP = "2026-07-01"
COUNT = 11_465
TENDER = "compiledRelease/tender/"
ITEM = TENDER + "items/0/"
RELEASE_ID = "compiledRelease/id"
CONTEXT = {
    "buyer_id": "compiledRelease/buyer/id", "buyer_name": "compiledRelease/buyer/name",
    "proc_id": TENDER + "procuringEntity/id", "proc_name": TENDER + "procuringEntity/name",
    "method": TENDER + "procurementMethod", "method_details": TENDER + "procurementMethodDetails",
    "award_criteria": TENDER + "awardCriteria", "award_criteria_details": TENDER + "awardCriteriaDetails",
    "value_amount": TENDER + "value/amount", "value_currency": TENDER + "value/currency",
    "budget_desc": "compiledRelease/planning/budget/description",
    "has_eauction": TENDER + "techniques/hasElectronicAuction",
    "has_framework": TENDER + "techniques/hasFrameworkAgreement", "covered_by": TENDER + "coveredBy",
}
PINS = {name.removesuffix(".jsonl.gz"): pin for name, pin in SOURCE_SHA256.items()}
EXCLUDED = [TENDER + "mainProcurementCategory", TENDER + "mainProcurementCategoryDetails (and its type_prefix)",
            ITEM + "classification/*", ITEM + "additionalClassifications/*"]


def csv_rows(archive, member):
    with archive.open(member) as raw, io.TextIOWrapper(raw, encoding="utf-8-sig", newline="") as stream:
        yield from csv.DictReader(stream, strict=True)


def text(row, key):
    return (row[key] or "").strip()


def overlap_kind(description, label):
    def key(s):
        return " ".join(unicodedata.normalize("NFKC", s).casefold().split())
    desc, catalog = key(description), key(label)
    if not desc or not catalog:
        return "missing"
    if desc == catalog:
        return "exact"
    if catalog in desc:
        return "desc_contains_cls"
    return "cls_contains_desc" if desc in catalog else "clean"


def match_releases(archives, frozen):
    selected = {}
    for year, path in archives.items():
        with zipfile.ZipFile(path) as archive:
            for row in csv_rows(archive, "records.csv"):
                pub = text(row, TENDER + "datePublished")
                if not START <= pub[:10] < STOP:
                    continue
                title = text(row, TENDER + "title")
                if not title:
                    continue
                ocid = text(row, "Open Contracting ID")
                group = process_key(text(row, "compiledRelease/planning/identifier"), ocid)
                if group not in frozen:
                    continue
                order = (pub, text(row, "compiledRelease/date"), ocid)
                if group not in selected or order < selected[group][0]:
                    selected[group] = (order, year, text(row, RELEASE_ID), title,
                                       text(row, TENDER + "mainProcurementCategoryDetails"),
                                       {alias: text(row, col) for alias, col in CONTEXT.items()})
    return selected


def child_tables(archives, releases):
    items, labels, lots = defaultdict(list), defaultdict(list), defaultdict(list)
    for year, path in archives.items():
        lookup = releases[year]
        with zipfile.ZipFile(path) as archive:
            for row in csv_rows(archive, "ten_items.csv"):
                gid = lookup.get(text(row, RELEASE_ID))
                if gid is None:
                    continue
                idx = len(items[gid])
                desc, code = text(row, ITEM + "description"), text(row, ITEM + "classification/id")
                items[gid].append(dict(group_id=gid, item_idx=idx, desc=desc, unit=text(row, ITEM + "unit/name"),
                    qty=text(row, ITEM + "quantity"), unit_val=text(row, ITEM + "unit/value/amount"),
                    unit_cur=text(row, ITEM + "unit/value/currency")))
                labels[gid].append(dict(group_id=gid, item_idx=idx, cls_id=code,
                    cls_seg=code[:2] + "000000" if len(code) >= 2 and code[:2].isdigit() else "",
                    cls_scheme=text(row, ITEM + "classification/scheme"),
                    overlap=overlap_kind(desc, text(row, ITEM + "classification/description"))))
            for row in csv_rows(archive, "ten_lots.csv"):
                gid = lookup.get(text(row, RELEASE_ID))
                if gid is not None and (title := text(row, TENDER + "lots/0/title")):
                    lots[gid].append(title)
    return items, labels, lots


def build(cache: Path, data: Path, dest: Path):
    manifest = read_manifest(data)
    categories = read_categories(data / "categories.csv")
    cat_lookup = category_lookup(categories)
    tracked = data / "tenders.csv.gz"
    verify_pinned_file(tracked, manifest["derived"][tracked.name])
    # The pinned title export is ordered. Stop before the first later CSV record.
    with gzip.open(tracked, "rt", encoding="utf-8", newline="") as stream:
        frozen = [Tender(**r) for r in islice(csv.DictReader(stream, strict=True), COUNT)]
    groups = {r.group_id for r in frozen}
    if len(groups) != COUNT or any(not START <= r.date < STOP for r in frozen):
        raise DataError("Unexpected development-window membership.")
    archives = {}
    for source in manifest["source"]["archives"]:
        if source["year"] in (2025, 2026):
            path = cache / source["filename"]
            verify_pinned_file(path, source)
            archives[source["year"]] = path
    selected = match_releases(archives, groups)
    if set(selected) != groups:
        raise DataError("Pinned archives and development tender identities differ.")
    releases = defaultdict(dict)
    for t in frozen:
        order, year, rid, title, detail, _ = selected[t.group_id]
        if (order[0][:10], order[1][:10], title, category_code(detail, cat_lookup)) != (t.date, t.release_date, t.title, t.code):
            raise DataError("A selected release differs from its pinned tender.")
        if rid in releases[year]:
            raise DataError("Duplicate release ID in the selected archive.")
        releases[year][rid] = t.group_id
    items, labels, lots = child_tables(archives, releases)
    stops = {"train": "2026-01-01", "q1": "2026-04-01", "q2": STOP}
    counts, timely, rows = Counter(), Counter(), Counter()
    with ExitStack() as stack:
        streams = {}
        for name in PINS:
            target = stack.enter_context((dest / (name + ".jsonl.gz")).open("wb"))
            streams[name] = stack.enter_context(gzip.GzipFile(filename="", fileobj=target, mode="wb", mtime=0, compresslevel=6))
        def write(name, row):
            streams[name].write((json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
            rows[name] += 1
        for tender in frozen:
            gid = tender.group_id
            cohort = next(k for k, stop in stops.items() if tender.date < stop)
            present = tender.release_date < stops[cohort]
            counts[cohort] += 1
            timely[cohort] += int(present)
            preds, targets = items[gid], labels[gid]
            by_seg = Counter(r["cls_seg"] for r in targets if r["cls_seg"])
            year, context = selected[gid][1], selected[gid][-1]
            write("tenders_predictors", dict(group_id=gid, cohort=cohort, date=tender.date,
                release_date=tender.release_date, as_of_cohort_ok=present, archive_year=year, title=tender.title,
                **context, lots=list(dict.fromkeys(lots[gid])), item_count=len(preds),
                unique_item_descs=list(dict.fromkeys(r["desc"] for r in preds if r["desc"])),
                unique_item_units=list(dict.fromkeys(r["unit"] for r in preds if r["unit"]))))
            write("tenders_labels_eval", dict(group_id=gid, cohort=cohort, code=tender.code,
                regime=categories[tender.code].regime if tender.code else "unmapped", item_seg_counts=by_seg,
                n_distinct_item_segs=len(by_seg), is_mixed_basket=len(by_seg)>1,
                item_overlap_counts=Counter(r["overlap"] for r in targets),
                qty_present_count=sum(bool(r["qty"]) for r in preds), item_count=len(preds)))
            for pred, target in zip(preds, targets, strict=True):
                write("items_predictors", dict(pred, cohort=cohort))
                write("items_labels_eval", dict(target, cohort=cohort))
    files = {}
    for name, digest in PINS.items():
        path = dest / (name + ".jsonl.gz")
        if sha256_file(path) != digest:
            raise DataError(f"Reconstructed {name} differs from its development pin.")
        files[path.name] = dict(path=path.name, rows=rows[name], size_bytes=path.stat().st_size, sha256=digest)
    result = dict(window=dict(start=START, stop_exclusive=STOP), max_date=max(t.date for t in frozen),
                  strictly_excludes_ge=STOP, cohorts=counts, as_of_cohort_ok_counts=timely,
                  excluded_leaking_fields=EXCLUDED, files=files)
    (dest / "manifest.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--from-bundle", type=Path, help="Export the title development CSV from the verified bundle")
    source.add_argument("--archives", type=Path, help="Directory containing pinned 2025.zip and 2026.zip")
    parser.add_argument("--output", type=Path, required=True, help="A new bundle directory, or a new CSV file with --from-bundle")
    parser.add_argument("--data", type=Path, default=Path("data"))
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Select a new output directory.")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output.parent) as tmp:
        stage = Path(tmp) / "result"
        if args.from_bundle:
            verify_bundle(args.from_bundle)
            tenders, labels = read_tender_rows(args.from_bundle)
            with stage.open("w", encoding="utf-8", newline="") as output:
                writer = csv.writer(output)
                writer.writerow(("group_id", "date", "release_date", "title", "code"))
                for row, label in zip(tenders, labels, strict=True):
                    writer.writerow((row["group_id"], row["date"], row["release_date"], row["title"], label["code"]))
        else:
            stage.mkdir()
            build(args.archives, args.data, stage)
        stage.rename(args.output)


if __name__ == "__main__":
    main()
