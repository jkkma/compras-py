# Model card

The browser provides a nine-category tender-title reviewer and a 56-segment line-item reviewer. Both use the frozen models described below.

## Tender titles

compras-py suggests up to three Paraguayan DNCP category codes for a Spanish tender title. Schema 3 model `dncp-tfidf-v3-0609862a-96ce158a` covers nine DNCP segments and has an internal `MANUAL_REVIEW` class. A reviewer can confirm a suggestion, enter another category, or leave the case pending.

## How suggestions are routed

The multinomial classifier ranks the nine supported categories using softmax scores. A second logistic regression estimates whether the top supported category will match the archived DNCP code. This acceptance model uses the top supported score and its clipped logit, the gaps from the runner-up and `MANUAL_REVIEW` scores, and the entropy across all ten classes. It learns a separate bias for each possible top supported category. [Training code](../src/compras_py/train.py)

For a title with recognized features, the top supported category becomes the suggestion when the acceptance score is at least **0.855** and the top supported score is at least as high as the `MANUAL_REVIEW` score. Cases sent to manual review can still show the same ranked shortlist. Empty titles and titles with no recognized features go to manual review with no shortlist. [Scoring code](../src/compras_py/model.py) · [Browser inference](../site/inference.mjs)

## Evaluation

Both models were trained on 8,734 tenders published in 2025. The acceptance model was fitted on out-of-fold predictions from five `GroupKFold` splits grouped by the normalized `title_key`. Both TF-IDF blocks and the classifier were refitted within each fold. The training target was whether the top supported code matched the archived code, so any out-of-scope title counted as an incorrect suggestion. [Training code](../src/compras_py/train.py) · [Data card](data.md)

January–March 2026 (Q1) was used to set the cutoff on the model with decoded Float16 coefficients. The `q1_dual_0.005_grid` rule chose the lowest cutoff from 0 to 1 in 0.005 increments that gave at least 96% observed accuracy across the full stream with at least 100 accepted titles, and at least 95% on titles absent from training by `title_key` with at least 50 accepted. At **0.855**, the model accepted 202 of 1,234 titles (16.4%) and matched the archived code on 196 of those 202 (97.0%). Among 888 unseen titles, it accepted 80 (9.0%) and matched 77 of the 80 (96.3%). These figures describe the data used to choose the cutoff. [Cutoff selection and full curve](../reports/q2.json)

April–June 2026 (Q2) was the development backtest and July–September 2026 (Q3) was the reserved final evaluation. Both applied the same cutoff. In the table, an accepted case is one routed to a suggestion by the model. The review decision remains with the person using the tool. Unseen titles have a `title_key` absent from earlier publication windows. [April–June report](../reports/q2.json) · [July–September report](../reports/q3.json)

| Measure | Q2 development | Q3 final |
| --- | ---: | ---: |
| Tenders accepted out of all tenders | 191 / 1,497 (12.8%) | 289 / 2,726 (10.6%) |
| Accepted suggestions matching the archived code | 182 / 191 (95.3%) | 263 / 289 (91.0%) |
| 95% Wilson interval for accepted accuracy | 91.3–97.5% | 87.1–93.8% |
| Tenders accepted out of all tenders with unseen titles | 104 / 1,204 (8.6%) | 195 / 2,277 (8.6%) |
| Accepted suggestions matching the archived code on unseen titles | 100 / 104 (96.2%) | 176 / 195 (90.3%) |
| Correct first displayed category among in-scope tenders | 355 / 391 (90.8%) | 640 / 707 (90.5%) |
| Correct code among the top three for in-scope tenders | 387 / 391 (99.0%) | 699 / 707 (98.9%) |

Q3 accepted accuracy fell short of the 95% evaluation target. Among the 26 errors, 23 tenders had an archived code outside the supported scope and three had an incorrect in-scope suggestion. Always offering the three most frequent training codes would have found the correct code in 380 of the 707 in-scope tenders. [Full and per-class results](../reports/q3.json)

The top-one and top-three counts use the category order shown to the reviewer, including cases sent to manual review that still have alternatives. Classification accuracy and the confusion matrix include the internal manual-review class. Per-suggestion routing metrics group cases by the predicted category after the manual-review veto and before the acceptance cutoff. In Q3, food (`50000000`) was predicted for 45 cases. Six went to manual review, 39 met the cutoff, and 34 of those matched the archived code. Vehicles (`25000000`) was predicted for 84 cases. Twenty-four went to manual review, 60 met the cutoff, and 56 of those matched the archived code. [Evaluation code](../src/compras_py/evaluate.py) · [Per-category results](../reports/q3.json)

## Examples

These English descriptions are translations. The model was evaluated on the original Spanish titles in the source data. The examples report the acceptance score that controls routing. Individual category scores determine the shortlist order. [Recorded examples](../reports/q3.json)

- **Purchase of tires, inner tubes, tire protectors and oils** (`pac:491123`). The model suggested `25000000` (vehicles and components) with an acceptance score of 0.921. The archived code `15000000` (fuels and lubricants) ranked third. The title mixes vehicle parts and oils, so the purchase specifications need review.
- **Purchase of food products** (`ocid:ocds-03ad3f-490789`). The model suggested `50000000` (food, beverages and tobacco) with an acceptance score of 0.997. The archived category was legacy code `14`, outside the supported scope.

## Method and reproducibility

The title is the only input. The `nfc_lower_accent_year_v1` preprocessor normalizes it to Unicode NFC, lowercases it, folds accented vowels while preserving `ñ`, removes standalone `20xx` year tokens, and collapses whitespace. The multinomial classifier uses logistic regression with `C=3.0`. Its TF-IDF blocks use word unigrams and bigrams and character n-grams of length three to five within padded token boundaries. Both use sublinear term frequency, a minimum document frequency of two, and separate L2 normalization. The 60,000-term cap applies to the character block. The frozen vocabularies contain 10,844 word features and 28,563 character features. [Training code](../src/compras_py/train.py) · [Scoring code](../src/compras_py/model.py)

Python evaluation uses the pinned `data/model.json.gz` (945,629 bytes). The browser loads the equivalent CPM2 export in `site/assets/model.f16.bin.gz` (763,686 bytes). Both store the classifier coefficients as Float16 and keep Float64 IDF weights, classifier intercepts and acceptance parameters. Both score in double precision. The version includes the first eight hex digits of `training_sha256` and of `policy_sha256`. The former digests the training rows, and the latter covers preprocessing, classes and labels, feature vocabularies, fitted parameters and the cutoff. [Model format](../src/compras_py/model.py) · [Browser packing code](../src/compras_py/pack_browser_model.py)

The Python and JavaScript parity test covers all 14,191 archived titles and the 4,223 Unicode NFD variants of the April–September titles, for 18,414 inputs in total. It checks the same shortlist order, routing status and reason, and suggested code, with an absolute tolerance of `1e-12` for both category and acceptance scores. [Parity tests](../tests/test_model.py)

The opt-in historical title benchmark, `make reproduce`, compares a temporary refit with the pinned model. It checks metadata, the cutoff and term mappings, with absolute tolerance `1e-7` for Float64 parameters and `rtol=2e-3`, `atol=1e-4` for Float16 coefficients. It verifies the browser export, checks the model, dataset and category table against the manifest’s SHA-256 hashes, and replays both quarterly reports against their reference counts. Run `make browser-model` to regenerate the browser export from the pinned model. [Installation and commands](../README.md#run-locally) · [Manifest](../data/manifest.json)

The evaluation uses compiled records whose titles and categories may reflect changes after initial publication. The time split uses publication date and groups records by process. These results describe retrospective agreement with archived DNCP codes. Use for private procurement or translated English titles would require separate evaluation. [Data card](data.md)

## Line-item segment review

The item reviewer ranks 56 modern DNCP segments for an uncoded line. Its five-epoch averaged linear classifiers use signed CRC32 word and character features. Description contributes 8,192 features. The contextual model adds 2,048 tender-title features and 1,024 role-specific buyer/procuring-entity features. Training used 651,818 lines from tenders published in 2025. Both inference engines decode the frozen Float16 weights. Scores rank segment alternatives. A reviewer records the final choice.

A complete title, buyer ID/name and procuring-entity ID/name select the contextual model. Missing fields select the description-only model. Empty or featureless descriptions are unusable. The product uses the equal-tender Q1 match-exact thresholds of 0.9067816138267517 for description and 0.8614435791969299 for context. Human confirmation stays pending even for above-cutoff suggestions. The tender view continues to use v3 at 0.855.

| Q3 frozen arm | Line top-1 / top-3 | Line precision / coverage | Equal-tender top-1 / top-3 | Equal-tender precision / coverage |
|---|---|---|---|---|
| Exact historical lookup | 38.27% / 39.15% | 94.57% / 40.46% | 35.10% / 35.79% | 95.07% / 36.92% |
| Description | 79.35% / 91.52% | 95.14% / 44.90% | 57.61% / 76.21% | 97.32% / 8.73% |
| Context | 86.71% / 95.44% | 93.34% / 77.48% | 73.02% / 87.32% | 95.25% / 24.60% |

These are single-arm results across 298,901 Q3 item lines in 2,726 tenders. Line and equal-tender operating points were calibrated separately on Q1. Equal-tender weighting gives each tender one vote within each reported slice. The browser uses the equal-tender cut for both uploads and paste. The line column describes a separate high-volume operating point. On the 165,652 descriptions absent from training with no measured catalog-text overlap, the contextual model reached 95.02% precision at 27.70% equal-tender coverage. The exact lookup served as a benchmark. [Q2 and its operating points](../reports/item-q2.json) · [Locked Q3 results](../reports/item-q3.json)

A separate replay of the deployed input-routing rule on Q2 assigned 139,245 lines to context and 222 lines from four tenders to the description fallback. With the equal-tender product cutoffs it returned 86,512 correct suggestions among 92,356 accepts, or 93.67% line precision at 66.22% line coverage. Equal-tender precision was 95.51% at 30.03% coverage. The Q3 report retains the original frozen model arms.

The mixed-basket detector uses 39 aggregate features of the description-only item predictions and v3 title probabilities. It uses a 120-tree estimator trained from out-of-fold 2025 predictions, grouped by normalized tender title. With a title and two or more usable descriptions it can raise a review cue at 0.59. The Q3 benchmark recorded 1,050 true alerts, 166 false alerts and 225 missed mixed baskets. Recall was 37.67% for baskets of two to five items and 91.40% for 21 or more. The drill-down groups contributing lines by their description-model predictions. Count shares describe the basket. The procurement officer determines its header.

Two enriched tender models gained correct suggestions in Q3 but missed the full-stream and novel-title 95% precision gates. A9 achieved 366/396 full and 265/289 novel. A2c achieved 340/375 full and 248/276 novel. The shipped tender suggestion route remains v3's nine-segment policy.

## Browser execution and verification

The title artifact is 763,686 bytes. The item worker fetches its description (876,295 bytes), context (1,203,170 bytes), and mixed detector (33,047 bytes) dependencies on demand. Class order, localized segment names, role-specific party metadata, integrity hashes and cutoffs are versioned together. Browser tests cover the exact rank and threshold decisions, model integrity failures, audit-only execution, cancelled and failed replacements, pagination and export. [Asset manifest](../site/assets/item-manifest.json) · [Worker](../site/review-worker.mjs)

On a Ryzen AI 9 365 in local headless Chromium 153, a synthetic 10,776-line basket with complete context and the mixed alert reached the first 50-row page in 0.75 s. Transferring every row for export took 41 ms. With one quarter of a CPU core and a 1 GiB memory limit, the same operations took 3.10 s and 97 ms. The constrained run peaked at 256 MiB across Chromium and the Node test driver. A cancellation sent during scoring was acknowledged in 92 ms. These measurements end when the page receives the worker message. Physical phones, network transfer and rendering can add latency. [Reproducible workload](../tests/browser/benchmark-items.mjs)
