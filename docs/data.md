# Data and provenance

compras-py retains one title per published procurement process in the [Dirección Nacional de Contrataciones Públicas (DNCP), Paraguay tender data](https://www.contrataciones.gov.py/datos/convocatorias). The source snapshot was retrieved on November 25, 2026. The records are public procurement notices and the categories are published by DNCP. [DNCP OCDS documentation](https://www.contrataciones.gov.py/datos/open-contracting-info) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [Data publication registry](https://data.open-contracting.org/es/publication/63)

The derived dataset selects a small subset of the publisher's columns, groups repeated calls, maps the published category description to a code, and keeps four publication windows. A model can train directly from the compressed CSV and category table without a data service or credentials. The complete publisher archives also contain tenderer and document details outside the dataset used here.

| File | Contents |
|---|---|
| `data/tenders.csv.gz` | 14,191 title-bearing process records in the four windows below |
| `data/categories.csv` | 25 legacy labels and 57 modern DNCP segment labels from the tender search filter, with English display labels |
| `data/manifest.json` | Archive URLs, retrieval date, publisher checksums, derived hashes and cohort counts |

The category table retains the original DNCP labels in `source_label` for matching and provides `label_en` for display.

## Links to published tenders

The demo includes 432 published notices in `site/assets/tender-notices.json`, with 48 examples for each of its nine supported categories. Each entry carries the DNCP planning number, the published Spanish title, the category code, and the publication date. Its link opens the individual convocatoria using the UUID from `compiledRelease/tender/id` in the pinned archives.

Some reissued calls share an archive identifier with an earlier call. The index skips titles that explicitly identify a later call. A check of individual DNCP notices found 16 category differences and two publication date differences among candidate notices. Those candidates were excluded from the link index. On November 29, 2026, all 432 included links were checked for the tender number, category code, title, and publication date. [Manifest exclusions](../data/manifest.json)

For each suggested category, the reviewer looks for an indexed notice that shares specific words with the input title. If none share a word, it labels the most recent indexed notice in that category as an example. The linked notice provides a real procurement record to inspect. A title alone can refer to several different processes.

## Record fields

| Field | Meaning |
|---|---|
| `group_id` | A six-digit DNCP planning number prefixed with `pac:`, or the full Open Contracting Identifier prefixed with `ocid:` |
| `date` | Tender publication date from `compiledRelease/tender/datePublished` |
| `release_date` | Compiled record date from `compiledRelease/date` |
| `title` | The publisher's title, with leading and trailing whitespace removed |
| `code` | The tender-level category code matched from the archived `compiledRelease/tender/mainProcurementCategoryDetails`. An empty value represents an unmapped detail. |

Only `title` is used as a feature. Dates use the local calendar days in the source timestamps. Some independent processes repeat the same wording, so later evaluation can distinguish titles with and without an earlier normalized match.

## Extraction and splits

1. Read `records.csv` by column name in the five pinned 2022–2026 ZIPs. The parser checks the archive size and SHA-256 against the manifest, verifies the ZIP member CRCs when reading, and checks the SHA-256 of `records.csv` against both the manifest and the publisher's `records.sha`. The combined source has 74,627 rows. Archive year follows the compiled release date. A release can be in a later archive than its publication date.
2. Group by `compiledRelease/planning/identifier`. When absent, recover the six-digit planning number from OCIDs matching `ocds-03ad3f-<six digits>-<call number>`. An explicit planning number must agree with a recognizable OCID. Other records use a full OCID key. Keep the earliest published title-bearing record per process. Sort ties by the compiled timestamp and OCID. The grouping spans all five archives before choosing publication windows.
3. Map the exact Unicode-normalized category label. When needed, remove a known procurement-type prefix and match the remaining label. Grouping by code allows the same DNCP segment to appear under different procurement types. Capture the legacy display code from the same portal selector as the modern labels. Legacy and out-of-scope modern codes remain in the full-stream benchmark as expected manual review cases. [DNCP tender search filter](https://www.contrataciones.gov.py/buscador/licitaciones.html) · [DNCP catalog manual](https://www.contrataciones.gov.py/dncp/wp-content/uploads/2024/09/Manual-de-codigo-de-catalogo.pdf)
4. Apply the half-open publication windows. Each process belongs to one window.

| Use | Publication window | Records | Modern | Legacy |
|---|---|---:|---:|---:|
| Train | January–December 2025 | 8,734 | 8,731 | 3 |
| Tune the review threshold | January–March 2026 | 1,234 | 1,227 | 7 |
| Development backtest | April–June 2026 | 1,497 | 1,493 | 4 |
| Reserved final test | July–September 2026 | 2,726 | 2,725 | 1 |

### What the dates can establish

The benchmark is retrospective. The compiled snapshot may contain amendments after the tender was published. For 1,314 tenders published in 2025, the source compiled release date falls in 2026. This timing difference establishes the possibility of hindsight. Measuring day-one routing requires verifying that the original published titles and eligible historical labels can actually be retrieved. A source release tagged as `tender` can also carry later awards and amendments. [DNCP release history](https://www.contrataciones.gov.py/datos/open-contracting-info) · [Example of a later cumulative release](https://www.contrataciones.gov.py/datos/api/v3/doc/ocds/releases/ocid/ocds-03ad3f-443855-1)

The benchmark scores agreement with the pinned archive labels. The tenders excluded from the notice index remain in the benchmark with their archived values. For example, Q3 tender `487093` has category `43000000` in the archive and was listed under `81000000` on its individual public notice when checked. The 16 category differences come from a check of selected notice candidates, so they cannot establish a discrepancy rate for the full dataset. [Manifest exclusions](../data/manifest.json) · [Public notice for tender 487093](https://www.contrataciones.gov.py/licitaciones/convocatoria/1f18761d-bdcf-65f2-a9ce-ad3c06789ffc.html)

## Rebuild from publisher archives

From the repository root, place the five matching files into a cache as `2022.zip` through `2026.zip` and run the command below with an environment where `compras_py` is installed.

```bash
python -m compras_py.prepare \
  --cache-dir .cache/dncp \
  --output .cache/rebuilt-tenders.csv.gz
```

The optional `--download` flag fetches missing archives. The five ZIPs total about 503 MB. The public URLs are mutable. The command compares byte sizes and SHA-256 hashes with the pinned snapshot and rejects changed files. Supply the matching originals to rebuild that snapshot. The frozen files in the repository are sufficient to rerun training even when the portal has updated its archives.

Reconstruction uses the included category table and verifies the uncompressed CSV SHA-256 in the manifest. The command requires an output path separate from the tracked frozen file. The tracked gzip also has its own checksum.

The following commands rebuild the demo's notice index from the same archives and compare it with the published copy. The rebuild verifies the index's byte size and SHA-256 in the manifest before writing the output.

```bash
python -m compras_py.prepare_notices --cache-dir .cache/dncp --output .cache/rebuilt-notices.json
cmp .cache/rebuilt-notices.json site/assets/tender-notices.json
```

## Reproducing the line-item reviewer

The item models use the same November 25 DNCP snapshot. The development bundle separates tender/item predictors from tender/item evaluation labels. It contains 8,734 training tenders from 2025, 1,234 Q1 2026 calibration tenders and 1,497 Q2 2026 development tenders. Trainer inputs for inference are limited to the description, tender title and the buyer/procuring-entity IDs and names. The party selector uses 2025 tender records. Item catalogue codes supply training targets. The item classification fields, additional classifications, procurement category and its detail/prefix stay outside the prediction interface.

The archive-based reconstruction reads annual source tables under a blind membership filter and emits only pre-July records. Use a verified four-file bundle directly if source access must exclude even transient parsing of other annual rows. The command pins the original 2025/2026 ZIPs and the tracked title snapshot and checks the four compressed result hashes. Output order and normalization are part of the build contract. Archive distribution is subject to the original DNCP snapshot remaining available. A mutable live API response cannot substitute for either pinned ZIP. [Bundle reconstruction](../src/compras_py/item_bundle.py) · [Expected input fingerprints](../src/compras_py/item_prepare.py)

For an exact refit, use Python 3.12.3 and the packages in requirements.txt. If you already have the verified development bundle, start with the item preparation command. To reconstruct the bundle first, supply the original archive bytes. Run the commands from the repository root.

```sh
export PYTHONPATH=src
python -m compras_py.item_bundle --archives /path/to/pinned-zips --output /tmp/compras-dev-bundle
python -m compras_py.item_prepare --bundle /tmp/compras-dev-bundle
make reproduce-items BUNDLE=/tmp/compras-dev-bundle OUTPUT=/tmp/compras-item-models
```

The refit verifies the training group folds, decoded model scoring, Q1 policies and Q2 counts before emitting browser artifacts. Use a fresh output directory. A clean clone serves the packaged assets directly. Routine CI runs synthetic fixtures and asset checks. The opt-in item reproduction uses physically bounded development files. The checked-in Q3 report contains aggregates from the one locked pass. [Training entry point](../src/compras_py/item_train.py) · [Q3 aggregates](../reports/item-q3.json)

`make dev-q2 BUNDLE=/tmp/compras-dev-bundle` uses the same bundle to refit the title model, compare its parameters with v3 and verify the Q1 and Q2 reference counts. All generated files for that check are temporary.

The quarter is defined by tender publication. Only 779 of the 2,726 Q3 tenders had compiled by September 30. Retrospective agreement with the snapshot does not establish which free text was available to the buyer before catalog selection. A clean text-overlap slice excludes measured exact and substring matches to the classified description.

The coded-file auditor uses declared DNCP catalog IDs to recover item segments and compares the header with count modes for the selected release. Legacy and incomplete classifications have separate statuses. It compares value-weighted winners only when the full basket has comparable numeric quantities, unit prices and a single currency. Missing quantity affected 239,429 of 298,901 Q3 lines. The 40 homogeneous header disagreements and 403 mixed headers outside the count modes are review flags. [Audit rules](../src/compras_py/coded_audit.py)
