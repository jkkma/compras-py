import gzip
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np

from compras_py.item_model import (
    ASSET_PATHS, DESC_N, ITEM_CLASSES, ITEM_MANIFEST_PATH, MIXED_FEATURES, THRESHOLDS, TITLE_CLASSES,
    ItemModel, MixedDetector, decode_it16, encode_it16, item_route, load_item_model, load_manifest,
    load_mixed_detector, mixed_features, read_asset, verify_release,
)
from compras_py.item_prepare import TENDER_PREDICTORS, known_parties, verify_bundle
from compras_py.item_train import reproduce


class ItemModelTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.desc = load_item_model()
        cls.context = load_item_model(route="context")

    def test_shipped_manifest_and_assets(self):
        manifest = load_manifest()
        self.assertEqual(len(manifest["classes"]), 56)
        self.assertEqual(manifest["thresholds"], THRESHOLDS)
        self.assertEqual({asset: manifest["assets"][asset]["bytes"] for asset in ("desc", "context", "mixed")}, {
            "desc": 876295, "context": 1203170, "mixed": 33047,
        })
        self.assertEqual(manifest["segments"]["50000000"]["en"], "Food, beverages and tobacco")
        parties = json.loads(read_asset(ITEM_MANIFEST_PATH, "parties"))
        self.assertEqual(set(parties), {"buyers", "procuringEntities"})
        for role, rows in parties.items():
            with self.subTest(role=role):
                self.assertTrue(rows)
                self.assertEqual(len(rows), len({party["id"] for party in rows}))
                self.assertTrue(all(set(party) == {"id", "name"} for party in rows))

    def test_frozen_ranks_on_synthetic_lines(self):
        description = "CAFÉ molido en paquetes de 250 g"
        context = ("Compra de insumos para escuelas", "9990", "Entidad de prueba", "0056", "Unidad de Prueba")
        desc_score = self.desc.predict(description)
        context_score = self.context.predict(description, *context)
        self.assertEqual(desc_score, self.desc.predict("CAFE\u0301 molido en paquetes de 250 g", *context))
        self.assertEqual(desc_score["codes"], ["50000000", "90000000", "72000000"])
        self.assertEqual(context_score["codes"], ["50000000", "72000000", "42000000"])
        self.assertAlmostEqual(desc_score["confidence"], 0.6544708609580994, places=6)
        self.assertAlmostEqual(context_score["confidence"], 0.2928605079650879, places=6)
        self.assertIsNone(desc_score["suggestion"])
        self.assertIsNone(context_score["suggestion"])

    def test_route_fallback_and_unusable_description(self):
        self.assertEqual(item_route("Lote", "015", "Entidad", "003", "Unidad"), "context")
        self.assertEqual(item_route("Lote", "015", "Entidad", "003", " "), "desc")
        self.assertEqual(item_route("", "", "", "", ""), "desc")
        for model in (self.desc, self.context):
            for text in ("", " ", "· ☕"):
                prediction = model.predict(text, "Lote", "015", "Entidad", "003", "Unidad")
                self.assertFalse(prediction["usable"])
                self.assertFalse(prediction["codes"])
                self.assertIsNone(prediction["suggestion"])

    def test_class_order_for_tied_logits(self):
        weights = np.zeros((DESC_N, len(ITEM_CLASSES)), dtype=np.float32)
        bias = np.zeros(len(ITEM_CLASSES), dtype=np.float32)
        predictor = ItemModel("desc", weights, bias)
        self.assertEqual(predictor.predict("Palabra")["codes"], list(ITEM_CLASSES[:3]))
        bias[3:] = -30
        bias[0] = 4
        bias[1:3] = -30
        self.assertEqual(predictor.predict("Palabra")["suggestion"], ITEM_CLASSES[0])

    def test_inclusive_float32_cutoff_preserves_adjacent_scores(self):
        for model in (self.desc, self.context):
            cutoff = np.float32(THRESHOLDS[model.route])
            below = np.nextafter(cutoff, np.float32(-np.inf))
            for score, suggestion in ((below, None), (cutoff, ITEM_CLASSES[0])):
                with self.subTest(route=model.route, score=score), patch(
                    "compras_py.item_model.score_matrix",
                    return_value=(np.array([[0, 1, 2]]), np.array([score]), np.zeros((1, 3))),
                ):
                    self.assertEqual(model.predict("Palabra")["suggestion"], suggestion)

    def test_invalid_digests_and_model_layout(self):
        manifest = load_manifest()
        packed = ITEM_MANIFEST_PATH.with_name(ASSET_PATHS["desc"]).read_bytes()
        raw = gzip.decompress(packed)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / ITEM_MANIFEST_PATH.name
            path.with_name(ASSET_PATHS["desc"]).write_bytes(packed)
            manifest["assets"]["desc"]["decodedSha256"] = "0" * 64
            path.write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, "Decoded asset failed verification"):
                read_asset(path, "desc")
            manifest["assets"]["desc"]["sha256"] = "0" * 64
            path.write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, "Compressed asset failed verification"):
                read_asset(path, "desc")
            manifest["classes"].reverse()
            path.write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, "class order"):
                load_manifest(path)
        for candidate, route in ((raw[:-1], "desc"), (raw, "context"), (b"BAD!", "desc")):
            with self.subTest(route=route, bytes=len(candidate)), self.assertRaises(ValueError):
                decode_it16(candidate, route)
        bias = self.desc.bias.copy()
        bias[0] = np.nan
        with self.assertRaisesRegex(ValueError, "Nonfinite"):
            decode_it16(encode_it16("desc", self.desc.weights, bias), "desc")

    def test_release_pin_rejects_a_changed_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / ITEM_MANIFEST_PATH.name
            path.write_bytes(ITEM_MANIFEST_PATH.read_bytes() + b"\n")
            # An equivalent JSON document still has different release bytes.
            load_manifest(path)
            with self.assertRaisesRegex(ValueError, "differs from the frozen release"):
                verify_release(path)


class MixedModelTest(unittest.TestCase):
    def test_frozen_feature_ties_and_usability(self):
        first_code, second_code = "15000000", "25000000"
        first, second = ITEM_CLASSES.index(first_code), ITEM_CLASSES.index(second_code)
        raw = [[0.1] * len(TITLE_CLASSES)] * 3
        top = [[first, second], [first, second], [second, 255]]
        confidence = [[0.75, 0.5], [0.75, 0.5], [0.75, -1]]
        present = [True, False, True]
        usable = [[True, True], [True, True], [True, False]]
        features, count = mixed_features(raw, present, top, confidence, usable)
        np.testing.assert_array_equal(count, [2, 2, 1])
        fields = {name: i for i, name in enumerate(MIXED_FEATURES)}
        self.assertEqual(features[0, fields["title_top_90000000"]], 1)
        self.assertEqual(features[0, fields[f"modal_class_{first_code}"]], 1)
        self.assertEqual(features[1, fields["title_eligible"]], 0)
        self.assertEqual(features[2, fields["usable_share"]], 0.5)
        score, alert = load_mixed_detector().predict(raw, present, top, confidence, usable)
        self.assertGreater(score[0], 0)
        np.testing.assert_array_equal(score[1:], [0, 0])
        np.testing.assert_array_equal(alert[1:], [False, False])

    def test_invalid_tree_and_item_index(self):
        raw = read_asset(ITEM_MANIFEST_PATH, "mixed")
        model = json.loads(raw)
        model["trees"][0][0] = [0, 1.0, 0, 1, False]
        with self.assertRaisesRegex(ValueError, "Invalid mixed detector node"):
            MixedDetector.decode(json.dumps(model).encode())
        with self.assertRaisesRegex(ValueError, "Unknown description-model segment"):
            mixed_features([[0.1] * len(TITLE_CLASSES)], [True], [[255]], [[0.7]], [[True]])


class PreparationTest(unittest.TestCase):
    def test_reproduction_preserves_an_existing_output_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp)
            existing = output / ASSET_PATHS["desc"]
            existing.write_bytes(b"previous output")
            with self.assertRaisesRegex(ValueError, "Choose a fresh output directory"):
                reproduce(Path("unused"), output, Path("unused"), Path("unused"), Path("unused"))
            self.assertEqual(existing.read_bytes(), b"previous output")

    def test_bundle_digest_checked_before_rows_are_opened(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            (path / TENDER_PREDICTORS).write_bytes(b"unexpected data")
            with self.assertRaisesRegex(ValueError, "differs from the pinned pre-July bundle"):
                verify_bundle(path)

    def test_party_directory_uses_2025_and_separates_roles(self):
        def tender(cohort, name, proc):
            return {
                "cohort": cohort, "buyer_id": "001", "buyer_name": name, "proc_id": "001", "proc_name": proc,
            }
        self.assertEqual(known_parties([
            tender("train", "Norte", "Unidad"), tender("train", "Central", ""),
            tender("train", "Norte", "Unidad"), tender("q1", "Otro", "Nuevo"),
            tender("q2", "Otro", "Nuevo"), tender("q2", "Otro", "Nuevo"),
        ]), {
            "buyers": [{"id": "001", "name": "Norte"}],
            "procuringEntities": [{"id": "001", "name": "Unidad"}],
        })


if __name__ == "__main__":
    unittest.main()
