import csv
import json
from pathlib import Path
import shutil
import tempfile
import unittest

import numpy as np

from compras_py.data import DataError, TENDER_FIELDS, Tender, read_categories, read_tenders, read_manifest, sha256_file
from compras_py.evaluate import (
    evaluate, keyword_prediction, known_threshold, model_benchmark, novel_titles, title_key,
    verify_evaluation_artifacts, wilson_interval,
)
from compras_py.model import MODEL_PATH, OTHER, SUPPORTED_CODES, load_model
from compras_py.train import select_dual_threshold, fit, export_payload, write_model


ROOT = Path(__file__).resolve().parents[1]


class EvaluationPolicyTest(unittest.TestCase):
    def test_published_title_artifact_hashes(self):
        # File-level integrity check. No decompression or evaluation of held-out rows.
        verify_evaluation_artifacts(ROOT / "data/tenders.csv.gz", ROOT / "data/categories.csv", ROOT / MODEL_PATH)

    def test_shortlist_and_routing_use_their_respective_populations(self):
        fuel, vehicles, office = "15000000", "25000000", "44000000"
        truth = np.array([fuel, fuel, OTHER, vehicles])
        predicted = np.array([OTHER, fuel, fuel, vehicles])
        accepted = np.array([False, True, False, True])
        ranked = np.array([[fuel, vehicles, office], [fuel, office, vehicles],
                           [fuel, vehicles, office], [vehicles, office, fuel]])
        metrics = model_benchmark(truth, predicted, accepted, ranked)
        self.assertEqual(3, metrics["in_scope"]["top1_correct"])
        self.assertEqual(3, metrics["in_scope"]["top3_correct"])
        self.assertEqual(2, metrics["classification_correct"])
        fuel_routes = metrics["by_suggested_class"][fuel]
        self.assertEqual((1, 1, 0.5), (fuel_routes["accepted"], fuel_routes["manual_review"], fuel_routes["coverage"]))
        self.assertIsNone(metrics["by_suggested_class"][office]["coverage"])

    def test_report_survives_quarters_with_only_previously_seen_titles(self):
        with tempfile.TemporaryDirectory() as directory:
            data = Path(directory) / "tenders.csv"
            training = [dict(group_id=f"s-{code}-{i}", date="2025-01-01", release_date="2025-01-01",
                             title=f"Ejemplo {code} suministro {i}", code=code)
                        for code in (*SUPPORTED_CODES, "72000000") for i in range(3)]
            with data.open("w", encoding="utf-8", newline="") as stream:
                writer = csv.DictWriter(stream, fieldnames=TENDER_FIELDS)
                writer.writeheader()
                writer.writerows(training)
                for identifier, date in [("repeat-q1", "2026-01-01"), ("repeat-q2", "2026-04-01")]:
                    writer.writerow(dict(training[0], group_id=identifier, date=date, release_date=date))
            rows = read_tenders(data, start="2025-01-01", stop="2026-01-01")
            model = Path(directory) / "fixture-model.gz"
            categories = ROOT / "data/categories.csv"
            write_model(model, export_payload(fit(rows), rows, read_categories(categories),
                                              load_model(ROOT / MODEL_PATH).acceptance, 0.855))
            report = evaluate(data, model, categories, "q2")
        self.assertEqual(1, report["full_stream"]["rows"])
        self.assertIsNone(report["threshold_selection"]["selected"])
        self.assertEqual(0, report["threshold_selection"]["eligible_rows"])
        unseen = report["unseen_titles"]
        self.assertEqual(0, unseen["rows"])
        self.assertEqual(0, unseen["in_scope"]["top1_correct"])
        self.assertIsNone(unseen["classification_accuracy"])
        self.assertIsNone(unseen["macro_f1"])
        self.assertIsNone(unseen["routing"]["coverage"])
        self.assertIsNone(unseen["by_class"][OTHER]["precision"])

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

    def test_select_dual_threshold_on_0005_grid(self):
        # At t=0.855: 50 novel (48 correct = 96%) + 50 repeat (48 correct) -> 96/100 = 96% full.
        # At t=0.850: 1 extra error drops full to 96/101 (<96%) and novel to 48/51 (<95%).
        truth = ["15000000"] * 101
        predicted = (
            ["15000000"] * 48 + [OTHER] * 2
            + ["15000000"] * 48 + [OTHER] * 2
            + [OTHER]
        )
        eligible = [True] * 101
        scores = [0.90] * 47 + [0.855] * 3 + [0.90] * 47 + [0.855] * 3 + [0.850]
        novel_mask = [True] * 50 + [False] * 50 + [True]
        threshold, curve = select_dual_threshold(truth, predicted, eligible, scores, novel_mask)
        self.assertEqual(0.855, threshold)
        point = next(row for row in curve if row["threshold"] == 0.855)
        self.assertEqual((100, 96, 50, 48), (
            point["accepted"], point["correct"], point["novel_accepted"], point["novel_correct"],
        ))
        # Breaking exact full 96% requirement (95/100 = 95%) must fail selection.
        predicted_fail_full = list(predicted)
        predicted_fail_full[50] = OTHER
        self.assertIsNone(select_dual_threshold(truth, predicted_fail_full, eligible, scores, novel_mask)[0])
        # Breaking exact novel 95% requirement (47/50 = 94%) must fail selection.
        predicted_fail_novel = list(predicted)
        predicted_fail_novel[0] = OTHER
        self.assertIsNone(select_dual_threshold(truth, predicted_fail_novel, eligible, scores, novel_mask)[0])
        # Requiring at least 100 full acceptances rejects 99/99 even at 100%.
        self.assertIsNone(select_dual_threshold(truth[:99], truth[:99], eligible[:99], [0.9] * 99, novel_mask[:99])[0])

    def test_evaluation_rejects_model_that_differs_from_pinned_artifact(self):
        with tempfile.TemporaryDirectory() as directory:
            model = Path(directory) / "model.json.gz"
            shutil.copyfile(ROOT / MODEL_PATH, model)
            data = Path(directory) / "tenders.csv.gz"
            data.write_bytes(b"synthetic dataset pin")
            pins = read_manifest(ROOT / "data")
            pins["derived"][data.name] = {"size_bytes": data.stat().st_size, "sha256": sha256_file(data)}
            (Path(directory) / "manifest.json").write_text(json.dumps(pins), encoding="utf-8")
            categories = ROOT / "data/categories.csv"
            verify_evaluation_artifacts(data, categories, model)
            with model.open("r+b") as stream:
                stream.seek(-1, 2)
                byte = stream.read(1)
                stream.seek(-1, 2)
                stream.write(bytes([byte[0] ^ 1]))
            with self.assertRaisesRegex(DataError, "pinned size or SHA-256"):
                verify_evaluation_artifacts(data, categories, model)
