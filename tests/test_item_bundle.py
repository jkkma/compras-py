import csv
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile

from compras_py import item_bundle, item_prepare
from compras_py.data import DataError, sha256_file


ROOT = Path(__file__).resolve().parents[1]
TENDER = "compiledRelease/tender/"
ITEM = TENDER + "items/0/"
RELEASE = "compiledRelease/id"
TITLE_FIELDS = ("group_id", "date", "release_date", "title", "code")
ITEM_FIELDS = (
    "description", "unit/name", "quantity", "unit/value/amount", "unit/value/currency",
    "classification/id", "classification/scheme", "classification/description",
)


def csv_string(fields, rows):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    writer.writerow(fields)
    writer.writerows(rows)
    return stream.getvalue()


def pin(path):
    return {"size_bytes": path.stat().st_size, "sha256": sha256_file(path)}


def expected_gzip(rows):
    output = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0, compresslevel=6) as stream:
        for row in rows:
            stream.write((json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))
    return output.getvalue()


class ItemBundleTests(unittest.TestCase):
    def test_reconstruct_release_aligned_development_files_and_export_titles(self):
        titles = [
            ("pac:123456", "2025-08-01", "2025-08-02", "Compra de alimentos", "50000000"),
            ("ocid:ocds-example-x", "2026-01-01", "2026-04-10", "Consultoría", "5"),
            ("pac:654321", "2026-04-01", "2026-04-04", "Detalle sin mapa", ""),
        ]
        scheme = "catalogoNivel5DNCP"
        context = {alias: "" for alias in item_bundle.CONTEXT}
        context.update(buyer_name="Institución")
        records = [
            ("ocds-03ad3f-123456-1", "", "r1", "2025-08-01T00:00:00-04:00", "2025-08-02T00:00:00-04:00",
             titles[0][3], "Bienes - Alimentos Bebidas y Tabaco", "poison tender category"),
            ("ocds-example-x", "", "r1", "2026-01-01T00:00:00-04:00", "2026-04-10T00:00:00-04:00",
             titles[1][3], "Consultoria - Consultorías, Asesorías e Investigaciones. Estudios y Proyectos de inversión", "poison"),
            ("ocds-extra-scope", "654321", "r2", "2026-04-01T01:00:00-04:00", "2026-04-04T00:00:00-04:00",
             titles[2][3], "Detalle desconocido", "poison"),
            ("ocds-extra-scope-later", "654321", "not-selected", "2026-04-01T02:00:00-04:00", "2026-04-04T00:00:00-04:00",
             "Later call", "Alimentos Bebidas y Tabaco", "poison"),
        ]
        items = [
            ("r1", "  PAN BLANCO  ", " unidad ", "1.0", "0.3", "PYG", "5010000001", scheme, "pan"),
            ("r1", "PAN BLANCO", "unidad", "0", "1", "PYG", "5100000001", scheme, "Pan blanco"),
            ("r1", "Árbol", "", "", "9", "USD", "1000000001", scheme, "tipo Árbol"),
            ("r2", "", "", "", "", "", "", "", ""),
            ("not-selected", "Must not join", "", "", "", "", "500123", scheme, "Must not join"),
        ]
        lots = [[("r1", "Uno"), ("r1", "Uno"), ("r1", "Dos")], [("r1", "Distinto"), ("not-selected", "Must not join")]]

        tender_rows = [
            dict(group_id=gid, cohort=cohort, date=date, release_date=release_date, as_of_cohort_ok=timely,
                 archive_year=year, title=title, **context, lots=lot, item_count=len(descs),
                 unique_item_descs=list(dict.fromkeys(d for d in descs if d)),
                 unique_item_units=["unidad"] if cohort == "train" else [])
            for (gid, date, release_date, title, _), (cohort, timely, year, lot, descs) in zip(titles, [
                ("train", True, 2025, ["Uno", "Dos"], ["PAN BLANCO", "PAN BLANCO"]),
                ("q1", False, 2026, ["Distinto"], ["Árbol"]),
                ("q2", True, 2026, [], [""]),
            ], strict=True)
        ]
        tender_labels = [
            dict(group_id=row[0], cohort=cohort, code=row[-1], regime=regime, item_seg_counts=counts,
                 n_distinct_item_segs=len(counts), is_mixed_basket=len(counts) > 1,
                 item_overlap_counts=overlaps, qty_present_count=qty, item_count=line_count)
            for row, (cohort, regime, counts, overlaps, qty, line_count) in zip(titles, [
                ("train", "modern", {"50000000": 1, "51000000": 1}, {"desc_contains_cls": 1, "exact": 1}, 2, 2),
                ("q1", "legacy", {"10000000": 1}, {"cls_contains_desc": 1}, 0, 1),
                ("q2", "unmapped", {}, {"missing": 1}, 0, 1),
            ], strict=True)
        ]
        frozen_items = [
            ("pac:123456", "train", 0, "PAN BLANCO", "unidad", "1.0", "0.3", "PYG", "5010000001", "50000000", scheme, "desc_contains_cls"),
            ("pac:123456", "train", 1, "PAN BLANCO", "unidad", "0", "1", "PYG", "5100000001", "51000000", scheme, "exact"),
            ("ocid:ocds-example-x", "q1", 0, "Árbol", "", "", "9", "USD", "1000000001", "10000000", scheme, "cls_contains_desc"),
            ("pac:654321", "q2", 0, "", "", "", "", "", "", "", "", "missing"),
        ]
        item_rows = [
            dict(group_id=gid, item_idx=index, desc=desc, unit=unit, qty=qty, unit_val=value, unit_cur=cur, cohort=cohort)
            for gid, cohort, index, desc, unit, qty, value, cur, _, _, _, _ in frozen_items
        ]
        item_labels = [
            dict(group_id=gid, item_idx=index, cls_id=code, cls_seg=seg, cls_scheme=source_scheme, overlap=overlap, cohort=cohort)
            for gid, cohort, index, _, _, _, _, _, code, seg, source_scheme, overlap in frozen_items
        ]
        expected = {
            "tenders_predictors": tender_rows, "tenders_labels_eval": tender_labels,
            "items_predictors": item_rows, "items_labels_eval": item_labels,
        }

        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            archives = []
            for i, (year, annual_records, annual_items) in enumerate([
                (2025, records[:1], items[:2]), (2026, records[1:], items[2:]),
            ]):
                path = root / f"{year}.zip"
                with zipfile.ZipFile(path, "w") as archive:
                    archive.writestr("records.csv", csv_string([
                        "Open Contracting ID", "compiledRelease/planning/identifier", RELEASE,
                        TENDER + "datePublished", "compiledRelease/date", TENDER + "title",
                        TENDER + "mainProcurementCategoryDetails", TENDER + "mainProcurementCategory",
                        *item_bundle.CONTEXT.values(),
                    ], [(*record, *context.values()) for record in annual_records]).encode("utf-8-sig"))
                    archive.writestr("ten_items.csv", csv_string([
                        RELEASE, *(ITEM + field for field in ITEM_FIELDS),
                        ITEM + "additionalClassifications/0/id",
                    ], [(*line, "poison item classification") for line in annual_items]).encode("utf-8-sig"))
                    archive.writestr("ten_lots.csv", csv_string(
                        [RELEASE, TENDER + "lots/0/title"], lots[i],
                    ).encode("utf-8-sig"))
                archives.append({"year": year, "filename": path.name, **pin(path)})
            (root / "categories.csv").write_bytes((ROOT / "data" / "categories.csv").read_bytes())
            tracked = root / "tenders.csv.gz"
            tracked.write_bytes(gzip.compress(csv_string(TITLE_FIELDS, titles).encode("utf-8"), mtime=0))
            (root / "manifest.json").write_text(json.dumps({
                "schema_version": 1,
                "source": {"archives": archives},
                "derived": {tracked.name: pin(tracked)},
            }), encoding="utf-8")

            raw = {name: expected_gzip(rows) for name, rows in expected.items()}
            pins = {name: hashlib.sha256(payload).hexdigest() for name, payload in raw.items()}
            dest = root / "reconstructed"
            with (
                patch.object(item_bundle, "COUNT", len(titles)), patch.object(item_bundle, "PINS", pins),
                patch.object(sys, "argv", ["item_bundle", "--archives", str(root), "--data", str(root), "--output", str(dest)]),
            ):
                item_bundle.main()
            manifest = json.loads((dest / "manifest.json").read_text())
            self.assertEqual(manifest["max_date"], "2026-04-01")
            self.assertEqual(manifest["cohorts"], {"train": 1, "q1": 1, "q2": 1})
            self.assertEqual(manifest["as_of_cohort_ok_counts"], {"train": 1, "q1": 0, "q2": 1})
            for name, rows in expected.items():
                filename = name + ".jsonl.gz"
                self.assertEqual((dest / filename).read_bytes(), raw[name], filename)
                self.assertEqual(manifest["files"][filename]["rows"], len(rows))

            exported = root / "title-dev.csv"
            with (
                patch.object(item_prepare, "SOURCE_SHA256", {name + ".jsonl.gz": digest for name, digest in pins.items()}),
                patch.object(item_prepare, "TENDER_COUNTS", {"train": 1, "q1": 1, "q2": 1}),
                patch.object(sys, "argv", ["item_bundle", "--from-bundle", str(dest), "--output", str(exported)]),
            ):
                item_bundle.main()
            with exported.open(encoding="utf-8", newline="") as stream:
                self.assertEqual(list(csv.reader(stream)), [list(TITLE_FIELDS), *map(list, titles)])

            rejected = root / "rejected"
            bad_pins = dict(pins, items_labels_eval="0" * 64)
            with (
                patch.object(item_bundle, "COUNT", len(titles)), patch.object(item_bundle, "PINS", bad_pins),
                patch.object(sys, "argv", ["item_bundle", "--archives", str(root), "--data", str(root), "--output", str(rejected)]),
                self.assertRaisesRegex(DataError, "items_labels_eval differs from its development pin"),
            ):
                item_bundle.main()
            self.assertFalse(rejected.exists())


if __name__ == "__main__":
    unittest.main()
