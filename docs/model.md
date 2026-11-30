# Model card

compras-py suggests up to three Paraguayan DNCP category codes for a Spanish tender title. It covers nine segments and has an internal review class. A reviewer can confirm a suggestion, enter another category, or leave the case pending. Scores rank suggestions and are compared with a fixed **0.78** threshold. Interpreting them as probabilities would require a calibration study.

## Evaluation

The model was trained on 8,734 tenders published in 2025. The threshold was selected using previously unseen titles from January–March 2026, where 78 of 82 suggestions above the threshold matched the archived category. April–June was used as a development backtest. The July–September evaluation uses the same threshold and archived reference labels. [April–June report](../reports/q2.json) · [July–September report](../reports/q3.json)

| July–September 2026 measure | Result |
| --- | ---: |
| Tenders evaluated | 2,726 |
| Suggestions above the threshold | 292 of 2,726 (10.7%) |
| Correct suggestions above the threshold | 269 of 292 (92.1%) |
| 95% Wilson interval for that accuracy | 88.5–94.7% |
| Correct first displayed category, for tenders in the nine supported segments | 639 of 707 (90.4%) |
| Correct code among the top three, for tenders in the nine supported segments | 699 of 707 (98.9%) |
| Accuracy of above-threshold suggestions on previously unseen titles | 183 of 200 (91.5%) |

Accuracy above the threshold fell short of the 95% target. Of the 23 errors, 21 had out-of-scope reference codes. The top-three list is a starting point for human review, especially when the correct code is known to be in one of the nine covered segments. Among the 707 in-scope cases, always offering the three most frequent training codes would have found the correct code 380 times. [Full and per-class results](../reports/q3.json)

The top-one and top-three counts use the category order shown to the reviewer, including flagged titles that still have alternatives. Classification accuracy and the confusion matrix include the internal manual-review class. Each category’s routing counts cover only tenders where that category won the classifier. For example, fuel ranked first across all classes for 18 Q3 titles. Four needed manual review and 14 met the threshold.

## Examples

These English descriptions are translations. The model was evaluated on the original Spanish titles in the source data.

- **Purchase of tires, inner tubes, tire protectors and oils.** DNCP recorded `15000000` (fuels and lubricants). The model ranked `25000000` (vehicles and components) first and the published code third. The title mixes vehicle parts and oils, so the purchase specifications need review.
- **Purchase of food products.** The model suggested `50000000` (food, beverages and tobacco) with a score of 0.995. The published category was legacy code `14`, outside the supported scope. A high score still requires review. [Recorded examples](../reports/q3.json)

## Method and reproducibility

The title is the only input feature. Model version 2 normalizes Spanish titles to Unicode NFC before lowercasing during training and prediction. Logistic regression uses TF-IDF word unigrams and bigrams, plus character sequences of three to five characters within words. Python evaluation uses the pinned Float64 model in `data/model.json.gz`. The browser downloads a 1.44 MB gzip export that stores IDF weights and coefficients as Float32 and keeps its intercept and inference arithmetic at double precision. The parity test checks ranking and routing for all 14,191 archived titles, plus the decomposed Unicode forms of all 4,223 April–September titles. It also checks that the top-three scores agree within `1e-7`. [Training code](../src/compras_py/train.py) · [Browser inference](../site/inference.mjs)

`make reproduce` refits a model in a temporary directory and compares its metadata and term mappings with the pinned model, using an absolute tolerance of `1e-7` for fitted numeric arrays. It verifies the compact browser export against that pinned model, checks the Python model, dataset and category table against the manifest’s SHA-256 hashes, and verifies the reference counts for April–June and July–September. Run `make browser-model` to regenerate the browser export. [Installation and commands](../README.md#run-locally) · [Final report](../reports/q3.json)

The evaluation uses compiled records, whose titles and categories may reflect changes after initial publication. The time split uses publication date and groups records by process. These results describe retrospective performance on DNCP data. Use for private procurement or translated English titles would require separate evaluation. [Data card](data.md)
