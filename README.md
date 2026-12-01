# compras-py

**Review category suggestions for Paraguayan public tenders.** Given a Spanish tender title, compras-py suggests up to three DNCP categories for a person to review.

**[Try the reviewer →](https://jkkma.github.io/compras-py/)** · [Model](docs/model.md) · [Data](docs/data.md) · [Evaluation](reports/q3.json)

[![The tender category reviewer in English](site/assets/reviewer.png)](https://jkkma.github.io/compras-py/)

The demo opens in Spanish. Use the language button to switch to English, as shown above.

## Using the reviewer

1. Enter a Spanish tender title or choose an example. In the English interface, examples show English descriptions while the model evaluates their original Spanish titles. For a small batch, upload a comma-separated UTF-8 CSV with a `title` column and up to 100 rows. The aliases `titulo` and `título` are also supported. Include only one title column.
2. Open a linked **DNCP notice** beside a suggestion to see a published tender in that category. The link opens in a new tab so you can return to your review. Compare the examples with the tender you are reviewing, then select a category or record your own decision.
3. In batch mode, include an optional `id` column to distinguish tenders with the same title. The table and downloaded CSV identify each tender by its source row and, when supplied, its ID. The export uses `source_row` for the CSV record number (header = 1) and `source_id` for the input ID. A quoted field can span lines within one record. Rows without a decision are exported as pending.

The review runs in your browser. Check the tender specification before confirming a category, especially when a purchase spans multiple categories. The model was trained and evaluated on Spanish titles. Its performance on English translations has not been established.

## Evaluation

Schema 3 model `dncp-tfidf-v3-0609862a-96ce158a` uses word and character TF-IDF with logistic regression to rank nine supported categories. A second logistic regression estimates whether the first category will match the archived code. The model routes the case to a suggestion when that acceptance score is at least 0.855 and the top category scores at least as high as the internal manual-review class. A person still makes the category decision. Both models were fitted on 2025 tenders grouped by process. January–March 2026 set the cutoff, April–June was used for development, and July–September was the reserved final evaluation. [Model card](docs/model.md)

| July–September 2026 measure | Result | Interpretation |
| --- | --- | --- |
| Correct category among the top three | **699 / 707 (98.9%)** | This measures the shortlist on the 707 titles with an archived code in the nine supported categories. |
| Accepted suggestions matching the archived code | **263 / 289 (91.0%)** | The model accepted **10.6% of all 2,726** titles for suggestion. Accuracy fell short of the 95% target. The 95% Wilson interval was 87.1–93.8%. |

This **retrospective** test scores suggestions against the archived category for each tender. Compiled records can include later amendments, and some archived codes differ from those on individual public notices. The quarterly reports contain counts, comparisons and error examples. [Final report](reports/q3.json) · [Development report](reports/q2.json) · [Data and provenance](docs/data.md)

## Run locally

To serve the included interface and model from the repository root:

```sh
python3 -m http.server 8000 --directory site
```

Open <http://localhost:8000/> in a modern browser with JavaScript and support for browser gzip decompression.

To refit the model and reproduce the evaluations using the included data and Python 3.12:

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m pip install -e . --no-deps
make reproduce
make test
```

`make reproduce` checks the refit against the pinned model in `data/model.json.gz`, verifies the CPM2 browser export, and checks the regenerated quarterly reports against their reference counts. Both artifacts store classifier coefficients as Float16 and keep Float64 IDF weights, classifier intercepts and acceptance parameters. Run `make browser-model` to rebuild the 763,686-byte `site/assets/model.f16.bin.gz` from the pinned model. Train a separate model with `python -m compras_py.train --output /tmp/model.json.gz`. `make test` uses Node.js for Python and JavaScript parity checks when it is available. [Python training code](src/compras_py/train.py) · [Browser inference](site/inference.mjs) · [Parity tests](tests/test_model.py) · [Browser tests](tests/browser/reviewer.test.mjs)

## Data and attribution

Source: [Dirección Nacional de Contrataciones Públicas (DNCP), Paraguay — tender data](https://www.contrataciones.gov.py/datos/convocatorias), snapshot retrieved November 25, 2026. The data is distributed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Preparation groups tenders by process and maps the published category to a code. See the [data card](docs/data.md) for the transformation rules and the [manifest](data/manifest.json) for source URLs and hashes. This is an independent project.
