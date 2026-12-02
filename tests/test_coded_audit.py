import json
from decimal import localcontext
from pathlib import Path
import re
import unittest

from compras_py.coded_audit import audit_coded_basket
from compras_py.data import read_categories
from compras_py.prepare import TYPE_PREFIXES


ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "coded-audit.json"


class CodedAuditTests(unittest.TestCase):
    def assertSubset(self, expected, actual):
        if isinstance(expected, dict) and expected:
            for key, value in expected.items():
                with self.subTest(key=key):
                    self.assertIn(key, actual)
                    self.assertSubset(value, actual[key])
        else:
            self.assertEqual(expected, actual)

    def test_shared_audit_cases(self):
        with localcontext() as context:
            context.prec = 4
            for case in json.loads(FIXTURES.read_text(encoding="utf-8")):
                with self.subTest(case=case["name"]):
                    self.assertSubset(case["expected"], audit_coded_basket(case["header"], case["items"]))

    def test_browser_category_metadata_matches_the_pinned_source(self):
        source = (ROOT / "site" / "coded-categories.mjs").read_text(encoding="utf-8")
        categories = read_categories(ROOT / "data" / "categories.csv")
        rows = json.loads(re.search(r"export const CATEGORIES = (\[.*?\]);", source, re.S)[1])
        prefixes = json.loads(re.search(r"export const TYPE_PREFIXES = (\[.*?\]);", source, re.S)[1])
        self.assertEqual(rows, [
            [c.code, c.source_label, c.label_en, c.regime] for c in categories.values()
        ])
        self.assertEqual(prefixes, sorted(TYPE_PREFIXES))

    def test_archive_count_positions(self):
        line = {"classificationScheme": "catalogoNivel5DNCP"}
        items = [{**line, "classificationId": code} for code in ["50", "50", "51", "52"]]
        for code, position in {
            "50000000": "unique_plurality_no_majority",
            "51000000": "minority",
            "53000000": "archive_segment_absent",
        }.items():
            with self.subTest(code=code):
                result = audit_coded_basket({"archiveCode": code}, items)
                self.assertEqual(result["archivePosition"], position)
        result = audit_coded_basket({"archiveCode": "51000000"}, items[:2])
        self.assertEqual(result["mixed"], "homogeneous")
        self.assertTrue(result["flags"]["homogeneousDisagreement"])

    def test_conflicting_code_and_published_detail_are_unmapped(self):
        item = {"classificationId": "50", "classificationScheme": "catalogoNivel5DNCP"}
        header = {"archiveCode": "50000000", "archiveDetail": "Productos Alimenticios"}
        self.assertEqual(audit_coded_basket(header, [item])["archivePosition"], "unmapped_or_missing_archive_code")
        header = {"archiveDetail": "Otro - Alimentos Bebidas y Tabaco"}
        self.assertEqual(audit_coded_basket(header, [item])["archivePosition"], "unmapped_or_missing_archive_code")


if __name__ == "__main__":
    unittest.main()
