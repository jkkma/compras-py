from pathlib import Path
import shutil
import tempfile
import unittest

import numpy as np

from compras_py.data import DataError, Tender
from compras_py.evaluate import (
    keyword_prediction, known_threshold, novel_titles, title_key, verify_evaluation_artifacts, wilson_interval,
)
from compras_py.model import OTHER


ROOT = Path(__file__).resolve().parents[1]


class EvaluationPolicyTest(unittest.TestCase):
    def test_exact_duplicate_keys_across_windows(self):
        self.assertEqual("adquisicion de cafe", title_key("ADQUISICIÓN--DE CAFÉ • 2025"))
        train = [Tender("pac:1", "2025-01-01", "2025-01-02", "COMPRA DE CAFÉ 2025", "50000000")]
        test = [
            Tender("pac:2", "2026-01-01", "2026-01-02", "compra de cafe 2026", "50000000"),
            Tender("pac:3", "2026-01-02", "2026-01-03", "Café para oficinas", "50000000"),
        ]
        self.assertEqual([False, True], novel_titles(test, train).tolist())

    def test_keyword_conflicts_require_review(self):
        self.assertEqual("15000000", keyword_prediction("Adquisición de combustibles"))
        self.assertEqual(OTHER, keyword_prediction("Transporte y limpieza"))
        self.assertEqual(OTHER, keyword_prediction("Adquisición"))

    def test_select_lowest_cutoff_that_meets_accuracy_and_support(self):
        gold = np.asarray(["15000000"] * 50 + [OTHER] * 10)
        predictions = np.asarray(["15000000"] * 60)
        scores = np.asarray([0.9] * 50 + [0.74] * 10)
        threshold, curve = known_threshold(gold, predictions, scores)
        self.assertEqual(0.75, threshold)
        self.assertEqual(50, curve[75]["correct"])
        self.assertIsNone(known_threshold(gold[:49], predictions[:49], scores[:49])[0])
        self.assertIsNone(known_threshold(gold, np.asarray([OTHER] * 60), scores)[0])
        self.assertIsNone(wilson_interval(0, 0))

    def test_evaluation_rejects_model_that_differs_from_pinned_artifact(self):
        with tempfile.TemporaryDirectory() as directory:
            model = Path(directory) / "model.json.gz"
            shutil.copyfile(ROOT / "site/assets/model.json.gz", model)
            data = ROOT / "data/tenders.csv.gz"
            categories = ROOT / "data/categories.csv"
            verify_evaluation_artifacts(data, categories, model)
            with model.open("r+b") as stream:
                stream.seek(-1, 2)
                byte = stream.read(1)
                stream.seek(-1, 2)
                stream.write(bytes([byte[0] ^ 1]))
            with self.assertRaisesRegex(DataError, "pinned size or SHA-256"):
                verify_evaluation_artifacts(data, categories, model)
