import csv
import gzip
from io import StringIO
import os
import json
from pathlib import Path
from shutil import which
import subprocess
import sys
from tempfile import TemporaryDirectory
from unicodedata import normalize
import unittest

from compras_py.model import (
    CLASSES, LEGACY_THRESHOLD, MODEL_PATH, SCHEMA_VERSION, SUPPORTED_CODES,
    THRESHOLD, _decode_floats, compute_policy_sha256, encode_f16, encode_f64, load_model,
    prepare_model, preprocess_title, suggest,
)
from compras_py.pack_browser_model import BROWSER_MODEL_PATH, pack_model
from compras_py.predict import predict_batch


class PredictionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model = load_model(MODEL_PATH)

    def test_predict_clear_and_empty_titles(self):
        result = suggest(self.model, "Compra de combustibles para vehículos")
        self.assertEqual("suggestion", result["status"])
        self.assertEqual("15000000", result["suggestion"]["code"])
        self.assertEqual("Fuels, fuel additives, lubricants and anti-corrosion materials", result["suggestion"]["label"])
        self.assertEqual(result["suggestion"], result["alternatives"][0])
        self.assertEqual("empty", suggest(self.model, "\u001f\u00a0")["reason"])
        result = suggest(self.model, "🐘")
        self.assertEqual("unknown_text", result["reason"])
        self.assertEqual([], result["alternatives"])

    def test_invalid_type(self):
        with self.assertRaisesRegex(TypeError, "The title must be a string"):
            suggest(self.model, None)

    def test_canonically_equivalent_titles_get_the_same_suggestion(self):
        title = "Adquisición de vehículos"
        decomposed = normalize("NFD", title)
        self.assertNotEqual(title, decomposed)
        prediction = suggest(self.model, title)
        self.assertEqual("25000000", prediction["suggestion"]["code"])
        self.assertEqual(prediction, suggest(self.model, decomposed))

    def test_batch_preserves_rows_and_disarms_formulas(self):
        for title_column in ("title", "titulo", " TÍTULO ", normalize("NFD", " TÍTULO ")):
            with self.subTest(title_column=title_column):
                outfile = StringIO()
                predict_batch(self.model, StringIO(f'{title_column}\n"Compra de combustibles, gasoil"\n=42\n'), outfile)
                reader = csv.DictReader(StringIO(outfile.getvalue()))
                self.assertEqual(
                    ["row", "title", "status", "reason", "suggested_code", "suggested_category",
                     "score", "alternatives", "model_version"],
                    reader.fieldnames,
                )
                first, second = list(reader)
                self.assertEqual("15000000", first["suggested_code"])
                self.assertTrue(first["suggested_category"].startswith("Fuels,"))
                self.assertEqual("Compra de combustibles, gasoil", first["title"])
                self.assertEqual("'=42", second["title"])

    def test_batch_preserves_record_numbers_and_empty_titles(self):
        infile = StringIO('title\r\n\r\n"Primera línea\r\nSegunda línea"\r\n""\r\nGasoil\r\n')
        outfile = StringIO()
        predict_batch(self.model, infile, outfile)
        output = list(csv.DictReader(StringIO(outfile.getvalue())))
        self.assertEqual(["2", "3", "4", "5"], [record["row"] for record in output])
        self.assertEqual(["", "Primera línea\r\nSegunda línea", "", "Gasoil"], [record["title"] for record in output])
        self.assertEqual(["empty", "empty"], [output[index]["reason"] for index in (0, 2)])

    def test_batch_rejects_bad_headers_and_row_shapes(self):
        for bad_csv in ("description\na\n", "titulo,titulo\na,b\n", "title,TÍTULO\na,b\n", "title\na,b\n"):
            outfile = StringIO()
            with self.subTest(bad_csv=bad_csv), self.assertRaises(ValueError):
                predict_batch(self.model, StringIO(bad_csv), outfile)
            self.assertEqual("", outfile.getvalue())

        outfile = StringIO()
        with self.assertRaisesRegex(ValueError, "Row 3 has the wrong number of columns"):
            predict_batch(self.model, StringIO('title\n"a\nb"\nc,d\n'), outfile)
        self.assertEqual("", outfile.getvalue())

    def test_cli_reports_invalid_custom_artifact(self):
        with TemporaryDirectory() as directory:
            artifact = Path(directory) / "partial-model.json.gz"
            with gzip.open(artifact, "wt", encoding="utf-8") as stream:
                json.dump({
                    "schema": SCHEMA_VERSION, "classes": list(CLASSES), "version": "test",
                    "training_sha256": "0" * 64, "threshold": THRESHOLD,
                }, stream)
            result = subprocess.run(
                [sys.executable, "-m", "compras_py.predict", "--model", str(artifact), "Gasoil"],
                capture_output=True, text=True,
            )
        self.assertEqual(2, result.returncode)
        self.assertIn("missing model field 'categories'", result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def test_training_rejects_unknown_category(self):
        with TemporaryDirectory() as directory:
            data = Path(directory) / "tenders.csv"
            artifact = Path(directory) / "model.json.gz"
            data.write_text(
                "group_id,date,release_date,title,code\n"
                "example,2025-01-01,2025-01-01,Gasoil,99999999\n", encoding="utf-8",
            )
            result = subprocess.run(
                [sys.executable, "-m", "compras_py.train", "--data", str(data), "--output", str(artifact)],
                capture_output=True, text=True,
            )
            self.assertFalse(artifact.exists())
        self.assertEqual(1, result.returncode)
        self.assertIn("Unknown DNCP categories: 99999999", result.stderr)

    def test_v3_preprocessing_float16_and_policy_digest(self):
        self.assertEqual("adquisicion de vehiculos 4x4 a4", preprocess_title("Adquisicio\u0301n de Vehículos 2025 4x4 A4"))
        self.assertEqual("ñ2025", preprocess_title("ñ2025"))
        self.assertEqual("ref_2025", preprocess_title("REF_2025"))
        self.assertEqual("ax-", preprocess_title("AX-2025"))
        self.assertEqual("/", preprocess_title("2025/2026"))
        self.assertEqual("aeiouaeiouaeiouaeiouñ aeiouñ", preprocess_title("ÁÉÍÓÚÀÈÌÒÙÂÊÎÔÛÄËÏÖÜÑ áéíóúñ"))

        values = [-1.5, 0.0, 0.25, 3.5]
        encoded = encode_f16(values)
        self.assertEqual(values, list(_decode_floats(encoded, len(values), "f16")))
        with self.assertRaisesRegex(ValueError, "Invalid numeric array"):
            _decode_floats(encoded, len(values) + 1, "f16")
        for non_finite in ("AH4=", "AHw=", "APw="):  # binary16 quiet NaN, +Inf, -Inf
            with self.assertRaisesRegex(ValueError, "Invalid numeric array"):
                _decode_floats(non_finite, 1, "f16")

        with gzip.open(MODEL_PATH, "rt", encoding="utf-8") as stream:
            payload = json.load(stream)
        self.assertEqual(compute_policy_sha256(payload), payload["policy_sha256"])
        tampered = dict(payload, threshold=0.5)
        with self.assertRaisesRegex(ValueError, "policy_sha256"):
            prepare_model(tampered)

    def test_v3_score_decision_and_legacy_v1_v2_compatibility(self):
        empty_decision = self.model.score_decision("   ")
        self.assertEqual("empty", empty_decision["reason"])
        self.assertIsNone(empty_decision["acceptance_score"])
        unknown_decision = self.model.score_decision("🐘")
        self.assertEqual("unknown_text", unknown_decision["reason"])
        self.assertIsNone(unknown_decision["acceptance_score"])
        valid_decision = self.model.score_decision("Compra de combustibles para vehículos")
        self.assertEqual("above_threshold", valid_decision["reason"])
        self.assertIsInstance(valid_decision["acceptance_score"], float)
        self.assertEqual(
            {"status", "reason", "suggestion", "alternatives", "model_version"},
            set(suggest(self.model, "Compra de combustibles para vehículos")),
        )

        # Verify legacy v1 and v2 JSON models still load and score.
        vocab = [
            {"kind": "word", "terms": ["gasoil"], "idf": encode_f64([1.0])},
            {"kind": "char", "terms": [" gaso"], "idf": encode_f64([1.0])},
        ]
        cats = [{"code": c, "label": c, "label_es": c} for c in SUPPORTED_CODES]
        coefs = [0.0] * (2 * len(CLASSES))
        coefs[0] = 3.0
        coefs[len(CLASSES)] = 3.0
        for legacy_schema in (1, 2):
            legacy = prepare_model({
                "schema": legacy_schema,
                "version": f"legacy-v{legacy_schema}",
                "training_sha256": "0" * 64,
                "threshold": LEGACY_THRESHOLD,
                "classes": list(CLASSES),
                "categories": cats,
                "vocabularies": vocab,
                "intercept": [0.0] * len(CLASSES),
                "coefficients": encode_f64(coefs),
            })
            res = suggest(legacy, "GASOIL")
            self.assertEqual("suggestion", res["status"])
            self.assertEqual("15000000", res["suggestion"]["code"])

    @unittest.skipUnless(which("node"), "Node.js verifies browser inference parity")
    def test_browser_and_python_parity(self):
        titles = [
            "Adquisición de combustibles para vehículos",
            "suministro de útiles, papeles y tóner de oficina",
            "reparación y mantenimiento de máquinas industriales",
            "ADQUISICIÓN DE INSUMOS VARIOS",
            "Consultoría para sistemas comunitarios de agua",
            "Compra de leche, arroz y otros víveres",
            "adquisición de equipos eléctricos; oficina",
            "limpieza\u001fdurante\u0085obra\u2007interna",
            "maquina\u0301ria — reparación",
            "a Ñ 😀",
            "año_2026 井戸 café",
            "𐐀𐐁 4×4",
            "Adquisición de vehículos",
            normalize("NFD", "Adquisición de vehículos"),
            "ñ2025",
            "REF_2025",
            "AX-2025",
            "2025/2026",
            "4x4",
            "A4",
            "ÁÉÍÓÚÀÈÌÒÙÂÊÎÔÛÄËÏÖÜÑ áéíóúñ",
            "\uFEFF",
            "\t \u00a0",
            "🐘",
            "",
        ]
        script = """
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
const {loadModel, scoreDecision, suggest} = await import(process.argv[1]);
const titles = JSON.parse(await readFile("/dev/stdin", "utf8"));
const compressed = await readFile(process.argv[2]);
const payload = gunzipSync(compressed);
globalThis.fetch = async () => new Response(compressed);
const model = await loadModel();
globalThis.fetch = async () => new Response(payload);
const decoded = await loadModel();
const predictions = titles.map(title => scoreDecision(model, title));
const suggestions = titles.map(title => suggest(model, title));
if (suggestions.some(item => Object.hasOwn(item, "acceptance_score"))) {
  throw new Error("suggest() must keep its 5-key public contract");
}
if (JSON.stringify(predictions) !== JSON.stringify(titles.map(title => scoreDecision(decoded, title)))) {
  throw new Error("gzip and uncompressed loading paths disagree");
}
console.log(JSON.stringify(predictions));
"""
        completed = subprocess.run(
            ["node", "--input-type=module", "-e", script, Path("site/inference.mjs").resolve().as_uri(), str(MODEL_PATH)],
            input=json.dumps(titles), text=True, capture_output=True, check=True,
        )
        for title, browser in zip(titles, json.loads(completed.stdout), strict=True):
            with self.subTest(title=title):
                python = self.model.score_decision(title)
                for key in ("status", "reason", "model_version"):
                    self.assertEqual(python[key], browser[key])
                if python["acceptance_score"] is None:
                    self.assertIsNone(browser["acceptance_score"])
                else:
                    self.assertAlmostEqual(python["acceptance_score"], browser["acceptance_score"], places=13)
                self.assertEqual(
                    [candidate["code"] for candidate in python["alternatives"]],
                    [candidate["code"] for candidate in browser["alternatives"]],
                )
                for left, right in zip(python["alternatives"], browser["alternatives"], strict=True):
                    self.assertEqual(left["label"], right["label"])
                    self.assertEqual(self.model.source_labels[left["code"]], right["label_es"])
                    self.assertAlmostEqual(left["score"], right["score"], places=13)
                if python["suggestion"]:
                    self.assertEqual(python["suggestion"]["code"], browser["suggestion"]["code"])
                else:
                    self.assertIsNone(browser["suggestion"])

    def test_browser_artifact_matches_reference(self):
        self.assertEqual(pack_model(self.model), gzip.decompress(BROWSER_MODEL_PATH.read_bytes()))

    @unittest.skipUnless(which("node"), "Node.js verifies the compact browser model")
    def test_compact_browser_model_matches_reference_decisions(self):
        titles = ["Combustible para vehículos", "Papel y equipo de oficina", "Servicios de limpieza",
                  "Construcción de un hospital", "Mantenimiento de equipos", "Equipo médico", "🐘", ""]
        titles += [normalize("NFD", title) for title in titles]
        if os.environ.get("COMPRAS_HISTORICAL_TITLE_PARITY") == "1":
            with gzip.open("data/tenders.csv.gz", "rt", encoding="utf-8", newline="") as stream:
                rows = list(csv.DictReader(stream))
            self.assertEqual(len(rows), 14_191)
            titles = [row["title"] for row in rows]
            titles += [normalize("NFD", row["title"]) for row in rows if row["date"] >= "2026-04-01"]
            self.assertEqual(len(titles), 18_414)
        script = """
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
const {loadModel, scoreDecision, suggest} = await import(process.argv[1]);
const titles = JSON.parse(readFileSync(0, "utf8"));
const compressed = readFileSync(process.argv[2]);
globalThis.fetch = async () => new Response(new ReadableStream({start(controller) {
  controller.enqueue(new Uint8Array(compressed.subarray(0, 1)));
  controller.enqueue(new Uint8Array(compressed.subarray(1)));
  controller.close();
}}));
const model = await loadModel();
const gzipConstructor = globalThis.DecompressionStream;
globalThis.DecompressionStream = undefined;
await assert.rejects(loadModel(), {code: "MODEL_GZIP_UNSUPPORTED"});
const raw = gunzipSync(compressed);
globalThis.fetch = async () => new Response(raw.subarray(0, raw.length - 1));
await assert.rejects(loadModel(), /invalid numeric array size/);
globalThis.fetch = async () => new Response(raw);
const decoded = await loadModel();
globalThis.DecompressionStream = gzipConstructor;
assert.deepEqual(decoded, model);
console.log(JSON.stringify(titles.map(title => {
  const result = scoreDecision(model, title);
  const publicResult = suggest(model, title);
  assert.equal(publicResult.status, result.status);
  assert.equal(publicResult.reason, result.reason);
  return [
    result.status, result.reason, result.model_version, result.suggestion?.code ?? null,
    result.alternatives.map(({code, score}) => [code, score]),
    result.acceptance_score,
  ];
})));
"""
        completed = subprocess.run(
            ["node", "--input-type=module", "-e", script, Path("site/inference.mjs").resolve().as_uri(),
             str(BROWSER_MODEL_PATH)],
            input=json.dumps(titles), text=True, capture_output=True, check=True,
        )
        self.assertEqual(len(titles), len(json.loads(completed.stdout)))
        for index, (title, browser) in enumerate(zip(titles, json.loads(completed.stdout), strict=True)):
            with self.subTest(row=index):
                python = self.model.score_decision(title)
                self.assertEqual(
                    [python["status"], python["reason"], python["model_version"],
                     (python["suggestion"] or {}).get("code")],
                    browser[:4],
                )
                self.assertEqual([candidate["code"] for candidate in python["alternatives"]],
                                 [code for code, _ in browser[4]])
                for candidate, (_, score) in zip(python["alternatives"], browser[4], strict=True):
                    self.assertAlmostEqual(candidate["score"], score, delta=1e-12)
                if python["acceptance_score"] is None:
                    self.assertIsNone(browser[5])
                else:
                    self.assertAlmostEqual(python["acceptance_score"], browser[5], delta=1e-12)
