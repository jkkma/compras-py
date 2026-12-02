import csv
import gzip
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from compras_py.data import (
    Category, DataError, TENDER_FIELDS, read_manifest, read_tenders, verify_frozen, verify_pinned_file,
)
from compras_py.fetch import resolve_archive
from compras_py.prepare import SOURCE_FIELDS, SourceTender, prepare_tenders, process_key, read_source_archive


ROOT = Path(__file__).resolve().parents[1]


class DataTests(unittest.TestCase):
    def test_frozen_snapshot_verifies_rows_categories_and_pins(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cats = root / "categories.csv"
            cats.write_text("code,source_label,label_en,regime\n15000000,Ejemplo,Example,modern\n", encoding="utf-8")
            raw = (",".join(TENDER_FIELDS) + "\nfixture,2025-01-01,2025-01-01,Ejemplo,15000000\n").encode()
            tenders = root / "tenders.csv.gz"
            tenders.write_bytes(gzip.compress(raw, mtime=0))
            derived = {p.name: {"size_bytes": p.stat().st_size, "sha256": hashlib.sha256(p.read_bytes()).hexdigest(),
                                "rows": 1} for p in (cats, tenders)}
            derived[tenders.name]["csv_sha256"] = hashlib.sha256(raw).hexdigest()
            window = {"start": "2025-01-01", "stop": "2026-01-01"}
            manifest = {"schema_version": 1, "derived": derived, "publication_window": window,
                        "cohorts": {"train": {**window, "rows": 1, "regimes": {"modern": 1}}}}
            (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            self.assertEqual(verify_frozen(root), {"train": 1})

    def test_published_notice_index_matches_pin(self):
        index = read_manifest(ROOT / "data")["notice_index"]
        verify_pinned_file(ROOT / index["path"], index)

    def test_notice_index_pin_rejects_cross_category_links(self):
        fixture = (ROOT / "tests/fixtures/notice-index.json").read_bytes()
        published = json.loads(fixture)
        canonical = (json.dumps(published, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
        index = {"size_bytes": len(canonical), "sha256": hashlib.sha256(canonical).hexdigest()}
        first = published["notices"][0]
        other = next(notice for notice in published["notices"] if notice["category_id"] != first["category_id"])
        first["url"], other["url"] = other["url"], first["url"]
        payload = (json.dumps(published, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        self.assertEqual(len(payload), index["size_bytes"])
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "tender-notices.json"
            path.write_bytes(payload)
            with self.assertRaisesRegex(DataError, "pinned size or SHA-256"):
                verify_pinned_file(path, index)

    def test_reader_respects_half_open_window_before_inspecting_payload(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "tenders.csv"
            with path.open("w", encoding="utf-8", newline="") as handle:
                writer = csv.writer(handle)
                writer.writerow(TENDER_FIELDS)
                writer.writerow(("p2", "2025-10-01", "2025-11-04", "Adquisición de combustible", "15000000"))
                writer.writerow(("p1", "2025-01-01", "2025-03-01", "Suministro de café", "50000000"))
                writer.writerow(("p1", "2026-01-01", "invalid", "", "invalid"))
            train = read_tenders(path, start="2025-01-01", stop="2026-01-01")
            self.assertEqual([(record.group_id, record.title) for record in train], [
                ("p1", "Suministro de café"), ("p2", "Adquisición de combustible"),
            ])
            with self.assertRaisesRegex(DataError, "expected a date"):
                read_tenders(path, start="2026-01-01", stop="2026-07-01")

    def test_process_reissue_and_unknown_category(self):
        scoped_code = "25000000"
        categories = {scoped_code: Category(scoped_code, "Vehículos - Accesorios", "Vehicles and accessories", "modern")}
        label = "Bienes - Vehi\u0301culos - Accesorios"
        original = SourceTender(
            "123456", "ocds-03ad3f-123456-1", "2025-01-03T09:20:00-03:00",
            "2026-02-02T08:00:00-03:00", "Adquisición de neumáticos", label,
        )
        reissue = SourceTender(
            "", "ocds-03ad3f-123456-2", "2026-02-07T10:15:00-03:00",
            "2026-02-08T10:00:00-03:00", "Compra de ruedas", label,
        )
        independent = SourceTender(
            "654321", "ocds-03ad3f-654321-1", "2026-02-09T10:15:00-03:00",
            "2026-02-11T10:00:00-03:00", original.title, "Etiqueta desconocida",
        )
        content = prepare_tenders(
            [reissue, independent, original], categories, start="2025-01-01", stop="2026-04-01",
        )
        rows = list(csv.DictReader(io.StringIO(content.decode("utf-8"))))
        self.assertEqual([row["group_id"] for row in rows], ["pac:123456", "pac:654321"])
        self.assertEqual([row["code"] for row in rows], [scoped_code, ""])
        self.assertEqual([row["title"] for row in rows], [original.title, original.title])
        self.assertEqual(rows[0]["release_date"], "2026-02-02")
        self.assertEqual(process_key("", "ocds-03ad3f-2025-319"), "ocid:ocds-03ad3f-2025-319")
        with self.assertRaisesRegex(DataError, "disagrees"):
            process_key("111111", "ocds-03ad3f-123456-2")

    def test_archive_verification_rejects_changed_payloads(self):
        payload = io.StringIO(newline="")
        writer = csv.writer(payload)
        writer.writerow(reversed(SOURCE_FIELDS.values()))
        writer.writerow(("Bienes - Etiqueta", "Comprar café", "2025-05-15", "2025-05-01", "ocds-03ad3f-123456-1", "123456"))
        member = payload.getvalue().encode("utf-8")
        member_hash = hashlib.sha256(member).hexdigest()
        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary)
            archive = cache / "2025.zip"
            with zipfile.ZipFile(archive, "w") as zipped:
                zipped.writestr("records.csv", member)
                zipped.writestr("records.sha", member_hash)
            manifest = {
                "filename": archive.name, "size_bytes": archive.stat().st_size,
                "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
                "records_sha256": member_hash, "records_rows": 1,
            }
            self.assertEqual(resolve_archive(manifest, cache), archive)
            self.assertEqual(read_source_archive(archive, manifest)[0].title, "Comprar café")
            with self.assertRaisesRegex(DataError, "source member SHA-256"):
                read_source_archive(archive, {**manifest, "records_sha256": "0" * 64})
            archive.write_bytes(b"unexpected bytes")
            with self.assertRaisesRegex(DataError, "original pinned archive"):
                resolve_archive(manifest, cache, allow_download=True)
            self.assertEqual(archive.read_bytes(), b"unexpected bytes")

    def test_changed_download_leaves_no_archive_or_partial(self):
        manifest = {"filename": "2026.zip", "url": "https://example.com/2026.zip", "size_bytes": 8, "sha256": "0" * 64}
        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary)
            with patch("compras_py.fetch.urlopen", return_value=io.BytesIO(b"changed upstream")):
                with self.assertRaisesRegex(DataError, "exceeds the pinned size"):
                    resolve_archive(manifest, cache, allow_download=True)
            self.assertEqual(list(cache.iterdir()), [])

    def test_download_preserves_archive_created_during_install(self):
        payload = b"verified archive"
        existing = b"different archive"
        manifest = {
            "filename": "2026.zip", "url": "https://example.com/2026.zip",
            "size_bytes": len(payload), "sha256": hashlib.sha256(payload).hexdigest(),
        }
        hardlink_to = Path.hardlink_to

        def install_after_concurrent_write(destination, partial):
            destination.write_bytes(existing)
            hardlink_to(destination, partial)

        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary)
            archive = cache / manifest["filename"]
            with (
                patch("compras_py.fetch.urlopen", return_value=io.BytesIO(payload)),
                patch.object(Path, "hardlink_to", install_after_concurrent_write),
            ):
                with self.assertRaisesRegex(DataError, "original pinned archive"):
                    resolve_archive(manifest, cache, allow_download=True)
            self.assertEqual(archive.read_bytes(), existing)
            self.assertEqual(list(cache.iterdir()), [archive])
