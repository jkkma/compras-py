# Model card

compras-py suggests up to three Paraguayan DNCP category codes for a Spanish tender title. It covers nine segments and has an internal review class. A reviewer can confirm a suggestion, enter another category, or leave the case pending. Scores rank suggestions and are compared with a fixed **0.78** threshold. Interpreting them as probabilities would require a calibration study.

## Evaluation

The model was trained on 8,734 tenders published in 2025. The threshold was selected using previously unseen titles from January–March 2026, where 76 of 80 suggestions above the threshold were correct. April–June was used as a development backtest, and the frozen model was evaluated on July–September. [April–June report](../reports/q2.json) · [July–September report](../reports/q3.json)

| July–September 2026 measure | Result |
| --- | ---: |
| Tenders evaluated | 2,726 |
| Suggestions above the threshold | 289 of 2,726 (10.6%) |
| Correct suggestions above the threshold | 266 of 289 (92.0%) |
| 95% Wilson interval for that accuracy | 88.3–94.6% |
| Correct code among the top three, for tenders in the nine supported segments | 699 of 707 (98.9%) |
| Accuracy of above-threshold suggestions on previously unseen titles | 180 of 197 (91.4%) |

Accuracy above the threshold fell short of the 95% target. Of the 23 errors, 21 had out-of-scope reference codes. The top-three list is a starting point for human review, especially when the correct code is known to be in one of the nine covered segments. Among the 707 in-scope cases, always offering the three most frequent training codes would have found the correct code 380 times. [Full and per-class results](../reports/q3.json)

## Examples

These English descriptions are translations. The model was evaluated on the original Spanish titles in the source data.

- **Purchase of tires, inner tubes, tire protectors and oils.** DNCP recorded `15000000` (fuels and lubricants). The model ranked `25000000` (vehicles and components) first and the published code third. The title mixes vehicle parts and oils, so the purchase specifications need review.
- **Purchase of food products.** The model suggested `50000000` (food, beverages and tobacco) with a score of 0.995. The published category was legacy code `14`, outside the supported scope. A high score still requires review. [Recorded examples](../reports/q3.json)

## Method and reproducibility

The title is the only input feature. Python training uses logistic regression with TF-IDF word unigrams and bigrams, plus character sequences of three to five characters within words. The compressed export contains the vocabulary, IDF weights and coefficients. The demo performs inference in JavaScript in the browser. Python and JavaScript produced the same decisions and ranking for all 1,497 April–June titles. Empty text, accents and Unicode characters were also tested. [Training code](../src/compras_py/train.py) · [Browser inference](../site/inference.mjs)

`make reproduce` refits a model in a temporary directory and compares its metadata and term mappings with the included model, using an absolute tolerance of `1e-7` for fitted numeric arrays. It then checks the included model, dataset and category table against the manifest’s SHA-256 hashes, evaluates the included model on the April–June and July–September splits, and verifies the reference counts. To train a new model separately, run `python -m compras_py.train --output /tmp/model.json.gz`. [Installation and commands](../README.md#run-locally) · [Final report](../reports/q3.json)

The evaluation uses compiled records, whose titles and categories may reflect changes after initial publication. The time split uses publication date and groups records by process. These results describe retrospective performance on DNCP data. Use for private procurement or translated English titles would require separate evaluation. [Data card](data.md)
