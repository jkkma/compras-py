import csv
from io import StringIO
import json
from pathlib import Path
from shutil import which
import subprocess
import unittest

from compras_py.model import MODEL_PATH, load_model, suggest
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

    def test_batch_preserves_rows_and_disarms_formulas(self):
        for title_column in ("title", "titulo"):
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

    def test_batch_rejects_bad_headers_and_row_shapes(self):
        for bad_csv in ("description\na\n", "titulo,titulo\na,b\n", "title,titulo\na,b\n", "title\na,b\n"):
            outfile = StringIO()
            with self.subTest(bad_csv=bad_csv), self.assertRaises(ValueError):
                predict_batch(self.model, StringIO(bad_csv), outfile)
            self.assertEqual("", outfile.getvalue())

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
            "\uFEFF",
            "\t \u00a0",
            "🐘",
            "",
        ]
        script = """
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
const {loadModel, suggest} = await import(process.argv[1]);
const titles = JSON.parse(await readFile("/dev/stdin", "utf8"));
const compressed = await readFile(process.argv[2]);
const payload = gunzipSync(compressed);
globalThis.fetch = async () => new Response(compressed);
const model = await loadModel();
globalThis.fetch = async () => new Response(payload);
const decoded = await loadModel();
const predictions = titles.map(title => suggest(model, title));
if (JSON.stringify(predictions) !== JSON.stringify(titles.map(title => suggest(decoded, title)))) {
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
                python = suggest(self.model, title)
                for key in ("status", "reason", "model_version"):
                    self.assertEqual(python[key], browser[key])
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
