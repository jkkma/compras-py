# compras-py

**Review category suggestions for Paraguayan public tenders.** Given a Spanish tender title, compras-py suggests up to three DNCP categories for a person to review.

**[Try the reviewer →](https://jkkma.github.io/compras-py/)** · [Model](docs/model.md) · [Data](docs/data.md) · [Evaluation](reports/q3.json)

[![The tender category reviewer in English](site/assets/reviewer.png)](https://jkkma.github.io/compras-py/)

The demo opens in Spanish. Use the language button to switch to English, as shown above.

## Using the reviewer

1. Enter a Spanish tender title or choose an example. In the English interface, examples show English descriptions while the model evaluates their original Spanish titles. For a small batch, upload a comma-separated UTF-8 CSV with a `title` column and up to 100 rows. The aliases `titulo` and `título` are also supported. Include only one title column.
2. Open a linked **DNCP notice** beside a suggestion to see a published tender in that category. The link opens in a new tab so you can return to your review. Compare the examples with the tender you are reviewing, then select a category or record your own decision.
3. In batch mode, download the review. Rows without a decision are exported as pending. The downloaded CSV uses English column names. Quoted CSV fields may contain commas and line breaks.

The review runs in your browser. Check the tender specification before confirming a category, especially when a purchase spans multiple categories. The model was trained and evaluated on Spanish titles. Its performance on English translations has not been established.

## Evaluation

The model combines word and character TF-IDF with logistic regression. It was trained on 2025 tenders grouped by procurement process, with nine target categories and an additional review class. A threshold was selected using January–March 2026 data. April–June was used for development and July–September for the final evaluation.

| July–September 2026 measure | Result | Interpretation |
| --- | --- | --- |
| Correct category among the top three | **699 / 707 (98.9%)** | Only 707 of the 2,726 titles belonged to one of the nine supported categories. |
| Correct top suggestion above the threshold | **266 / 289 (92.0%)** | These 289 cases cover **10.6% of all 2,726** titles. Accuracy was below the 95% target. |

This is a **retrospective** test: compiled records may include changes made after the original publication. The [final report](reports/q3.json) includes counts, comparisons and error examples. The [development report](reports/q2.json) covers April–June. See [data and provenance](docs/data.md) and the [model card](docs/model.md) for methods and limitations.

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

`make reproduce` refits a model in a temporary directory and compares it with the included model, then verifies the pinned artifacts and recreates and checks the development and final reports. To train a new model separately, run `python -m compras_py.train --output /tmp/model.json.gz`. Explore the [Python training code](src/compras_py/train.py), [browser inference](site/inference.mjs), and [browser review and export tests](tests/browser/reviewer.test.mjs).

## Data and attribution

Source: [Dirección Nacional de Contrataciones Públicas (DNCP), Paraguay — tender data](https://www.contrataciones.gov.py/datos/convocatorias), snapshot retrieved November 25, 2026. The data is distributed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Preparation groups tenders by process and maps the published category to a code. See the [data card](docs/data.md) for the transformation rules and the [manifest](data/manifest.json) for source URLs and hashes. This is an independent project.
