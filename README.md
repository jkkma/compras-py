# compras-py

**Review category suggestions and catalog consistency for Paraguayan public tenders.** compras-py runs locally in the browser with three review modes: a nine-category tender-title reviewer, a 56-segment line-item / OCDS reviewer with a mixed-basket review cue, and a deterministic coded-file OCDS auditor.

**[Try the reviewer →](https://jkkma.github.io/compras-py/)** · [Model](docs/model.md) · [Data](docs/data.md) · [Title Evaluation](reports/q3.json) · [Line-Item Evaluation](reports/item-q3.json)

The demo opens in Spanish. Use the language button to switch to English.

## Using the reviewer

1. **By title (`Por título`)**: Enter a Spanish tender title in the editable field, or choose `Varios títulos (CSV)` to upload a comma-separated UTF-8 CSV with a `title` (`titulo` / `título`) column (up to 100 rows) and an optional `id` column. The reviewer suggests up to three of its nine supported DNCP categories and links a published **DNCP notice** beside each alternative. No decision is pre-selected; rows without a decision export as `pending`.
2. **Line items / OCDS (`Por ítems`)**: Paste uncoded Spanish item descriptions (one per line) or upload a local UTF-8 item CSV or OCDS JSON file (release, release package, or record package with `compiledRelease`; up to 25,000 items / 25 MiB). The reviewer ranks up to three of **56 modern DNCP UNSPSC segments** per line inside a local Web Worker with paginated tables and formula-safe CSV export:
   - **Contextual route** runs only when all five tender context fields (title, buyer ID/name, procuring-entity ID/name) are provided; partial or missing context falls back visibly to the **description-only route**.
   - **Mixed-basket review cue** flags baskets with a title and at least two usable descriptions whose description-only item predictions suggest multiple segments, with drill-down filters for the contributing segments. It is a review cue and never overrides a tender header automatically.
   - Catalog codes in uploaded files are isolated from ML inputs; models for this tab load lazily only when you open it.
3. **Coded OCDS audit (`Verificar códigos`)**: Upload an already-coded OCDS JSON or coded CSV to check consistency between the archived tender header and item `catalogoNivel5DNCP` codes (homogeneous disagreements, mixed headers outside item-count modes, missing header codes, missing item quantities, and exact-decimal value checks when comparable). This tab runs strictly local deterministic rules and loads **no ML models**.

Everything runs locally in your browser without sending titles or files to a server. Always verify the tender specification before confirming a category. The ML models were trained and evaluated on Spanish DNCP text; performance on translated English text has not been established.

## Power BI audit report

[Cola de revisión](powerbi/AuditoriaDNCP.pbip) is a one-page Spanish report for the person assigning a batch of coded tenders for review. It lists the number of audited records affected by each issue. Select a reason under **Filtrar por motivo** to see the matching tender IDs, their header codes, the most frequent item segments (including ties), and item counts. The queue puts homogeneous disagreements first, followed by mixed tenders whose header falls outside the most frequent segments.

1. With the repository downloaded or cloned, open `powerbi/AuditoriaDNCP.pbip` in Power BI Desktop for Windows. Keep the adjacent `.Report` and `.SemanticModel` folders together. Select **Home → Refresh** to try the built-in example. It contains six fictional records, five of which have findings.
2. To use your own batch, open **Verificar códigos** in the browser reviewer, audit a coded CSV or OCDS file, and export the audit results as CSV. You can practice with the [example input](powerbi/ejemplo-lote.csv).
3. In Desktop, open **Home → Transform data → Edit parameters**. Set **ArchivoAuditoria** to the full local path of the **exported audit CSV**, apply the change, and refresh. Clear the parameter to return to the example.

**Registros en el lote** counts each exported basket or release once, including records without findings. **Registros para revisar** counts each matching record once under the current selection. Issue counts can overlap. In the example, record `001` has both a homogeneous disagreement and a missing quantity. Two releases of the same tender stay separate, identifiable by their **N.º**. A difference between the header and item codes is a reason to inspect the source.

## Evaluation

All models were trained on 2025 DNCP records, calibrated on January–March 2026 (Q1), developed on April–June 2026 (Q2), and evaluated once on the reserved July–September 2026 (Q3) cohort (`2,726` tenders, `298,901` item lines).

### Tender titles (9 supported categories, schema 3 v3)

Schema 3 model `dncp-tfidf-v3-0609862a-96ce158a` uses word and character TF-IDF with logistic regression plus an acceptance model routed at **0.855**. Two enriched tender-level arms (`A9` and `A2c`) missed the 95% full-stream and novel-title precision gates on Q3 (`366/396` and `340/375`) and were not shipped. [Model card](docs/model.md) · [Q3 title report](reports/q3.json)

| July–September 2026 title measure | Result | Interpretation |
| --- | --- | --- |
| Correct category among the top three | **699 / 707 (98.9%)** | Shortlist accuracy on the 707 titles with an archived code in the nine supported categories. |
| Accepted suggestions matching the archived code | **263 / 289 (91.0%)** | Accepted **10.6% of all 2,726** titles; fell short of the 95% target (95% Wilson interval 87.1–93.8%). |

### Line-item segments (56 modern segments) & mixed-basket cue

Item models use five-epoch averaged linear classifiers over signed CRC32 features (`876 KB` description-only; `1.20 MB` contextual) with Q1 equal-tender match-exact cutoffs (`0.9068` description, `0.8614` context). The `33 KB` mixed-basket cue uses 120 trees over 39 description-item and v3-title aggregate features (cutoff `0.59`). [Model card](docs/model.md) · [Q3 item report](reports/item-q3.json) · [Q2 item report](reports/item-q2.json)

| July–September 2026 item measure (298,901 lines / 2,726 tenders) | Result | Interpretation |
| --- | --- | --- |
| Description-only route (top-1 / top-3; equal-tender P / C) | **79.35% / 91.52%** · **97.32% / 8.73%** | Line-weighted operating point: 95.14% precision at 44.90% coverage. |
| Contextual route (top-1 / top-3; equal-tender P / C) | **86.71% / 95.44%** · **95.25% / 24.60%** | On 165,652 unseen non-overlapping lines: **95.02%** equal-tender precision at **27.70%** coverage. |
| Mixed-basket review cue (`>= 2` items + title) | **86.35% precision / 82.35% recall** | `1,050` true alerts, `166` false alerts, `225` missed (`0.939` AUROC across all 2,726 tenders; `0.901` among the 2,166 with 2+ items; recall `37.67%` on 2–5 items, `91.40%` on 21+). |
| Deterministic coded-file audit | **40** homogeneous disagreements · **403** mixed headers outside count modes | Missing quantity affected `239,429 / 298,901` lines (80.10%). |

These **retrospective** evaluations measure agreement with archived DNCP compiled records, which can include later amendments and differ from individual public notices. Human confirmation remains necessary. [Data and provenance](docs/data.md)

## Run locally

To serve the included interface and models from the repository root:

```sh
python3 -m http.server 8000 --directory site
```

Open <http://localhost:8000/> in a modern browser with JavaScript and support for browser gzip decompression.

To run the Python test suite, asset integrity checks, and Chromium browser tests:

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m pip install -e . --no-deps
make test
make verify-assets
```

Run `make reproduce` to refit the pinned title model and verify quarterly reports, or `make reproduce-items BUNDLE=/path/to/dev-bundle OUTPUT=/tmp/item-models` to refit the line-item models from the bounded pre-July development bundle (see [Data and provenance](docs/data.md#reproducing-the-line-item-reviewer)). To run browser unit, Playwright, accessibility, and worker tests against a local Pages subpath:

```sh
npm --prefix tests/browser ci
npx --prefix tests/browser playwright install --with-deps chromium --only-shell
python3 tests/browser/serve.py --port 8000 &
DEMO_URL=http://127.0.0.1:8000/compras-py/ npm --prefix tests/browser test
```

[Title training](src/compras_py/train.py) · [Line-item training](src/compras_py/item_train.py) · [Coded audit](src/compras_py/coded_audit.py) · [Browser worker](site/review-worker.mjs) · [Browser tests](tests/browser/item-reviewer.test.mjs)

## Data and attribution

Source: [Dirección Nacional de Contrataciones Públicas (DNCP), Paraguay — tender data](https://www.contrataciones.gov.py/datos/convocatorias), snapshot retrieved November 25, 2026. The data is distributed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See the [data card](docs/data.md) for transformation rules and the [manifests](data/manifest.json) (`site/assets/item-manifest.json`) for checksums and provenance. This is an independent project.
