"""Fit the TF-IDF classifier and calibrated acceptance gate, select Q1 cutoff, and export Schema v3."""

from __future__ import annotations

import argparse
from collections import Counter
import csv
import hashlib
import json
import math
from pathlib import Path
from typing import Sequence

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold
from sklearn.pipeline import FeatureUnion, Pipeline
from threadpoolctl import threadpool_limits

from .data import Tender, read_categories, read_tenders, title_key
from .model import (
    BACKTEST_START, CLASSES, MODEL_PATH, OTHER, PREPROCESSING, Q1_FULL_MIN_ACCEPTED,
    Q1_FULL_TARGET_PCT, Q1_NOVEL_MIN_ACCEPTED, Q1_NOVEL_TARGET_PCT, SCHEMA_VERSION, START,
    SUPPORTED_CODES, THRESHOLD_GRID_STEPS, THRESHOLD_START, THRESHOLD_STEP, ACCEPTANCE_FEATURES,
    AcceptanceModel, Model, compute_policy_sha256, encode_f16, encode_f64, load_model,
    prepare_model, preprocess_title, write_gzip_artifact,
)


REFIT_TOLERANCE = 1e-7
BASE_C = 3.0
META_C = 1.0
LOGIT_CLIP = 1e-6
ENTROPY_CLIP = 1e-12
WILSON_Z = 1.959963984540054


def label_for(code: str) -> str:
    return code if code in SUPPORTED_CODES else OTHER


def fingerprint(rows: list[Tender]) -> str:
    digest = hashlib.sha256()
    for row in rows:
        digest.update(json.dumps(
            [row.group_id, row.date, row.release_date, row.title, row.code],
            ensure_ascii=False, separators=(",", ":"),
        ).encode())
        digest.update(b"\n")
    return digest.hexdigest()


def wilson_interval(correct: int, accepted: int) -> list[float] | None:
    if not accepted:
        return None
    accuracy = correct / accepted
    divisor = 1 + WILSON_Z * WILSON_Z / accepted
    center = (accuracy + WILSON_Z * WILSON_Z / (2 * accepted)) / divisor
    margin = WILSON_Z * math.sqrt(
        accuracy * (1 - accuracy) / accepted + WILSON_Z * WILSON_Z / (4 * accepted**2)
    ) / divisor
    return [max(0.0, center - margin), min(1.0, center + margin)]


def _normalize_title_v3(title: str) -> str:
    return preprocess_title(title, PREPROCESSING)


def fit(rows: list[Tender], *, word_and_char: bool = True, preprocessing: str = PREPROCESSING) -> Pipeline:
    preprocessor = _normalize_title_v3 if preprocessing == PREPROCESSING else preprocess_title
    inputs = [("word", TfidfVectorizer(
        ngram_range=(1, 2), sublinear_tf=True, min_df=2, preprocessor=preprocessor,
    ))]
    if word_and_char:
        inputs.append(("char", TfidfVectorizer(
            analyzer="char_wb", ngram_range=(3, 5), sublinear_tf=True, min_df=2,
            max_features=60_000, preprocessor=preprocessor,
        )))
    pipeline = Pipeline([
        ("tfidf", FeatureUnion(inputs)),
        ("model", LogisticRegression(C=BASE_C, max_iter=500, random_state=42)),
    ])
    with threadpool_limits(limits=2):
        pipeline.fit([row.title for row in rows], [label_for(row.code) for row in rows])
    if tuple(pipeline.classes_) != CLASSES:
        raise ValueError("Training rows must cover all supported codes and manual review")
    return pipeline


def _acceptance_features_from_probs(raw_probs: np.ndarray, class_order: Sequence[str]) -> tuple[np.ndarray, np.ndarray]:
    order = list(class_order)
    sup_idx = [order.index(code) for code in SUPPORTED_CODES]
    oos_idx = [index for index, code in enumerate(order) if code not in SUPPORTED_CODES]
    sup = raw_probs[:, sup_idx]
    p_other = raw_probs[:, oos_idx].sum(axis=1)
    probs_10 = np.hstack([sup, p_other[:, None]])

    # Match sorted(..., key=(score, index), reverse=True) deterministic tie-break.
    best_idx = (len(SUPPORTED_CODES) - 1) - np.argmax(sup[:, ::-1], axis=1)
    second_idx = np.empty(len(sup), dtype=int)
    for row_index, scores_row in enumerate(sup):
        ranked = sorted(
            range(len(SUPPORTED_CODES)), key=lambda idx: (float(scores_row[idx]), idx), reverse=True,
        )
        best_idx[row_index] = ranked[0]
        second_idx[row_index] = ranked[1]

    p1 = sup[np.arange(len(sup)), best_idx]
    p2 = sup[np.arange(len(sup)), second_idx]
    clipped_p1 = np.clip(p1, LOGIT_CLIP, 1.0 - LOGIT_CLIP)
    logit_p1 = np.log(clipped_p1 / (1.0 - clipped_p1))
    entropy = -(probs_10 * np.log(np.clip(probs_10, ENTROPY_CLIP, 1.0))).sum(axis=1)
    scalars = np.column_stack([logit_p1, p1, p1 - p2, p1 - p_other, entropy])
    one_hot = np.eye(len(SUPPORTED_CODES), dtype=np.float64)[best_idx]
    return np.hstack([scalars, one_hot]), best_idx


def fit_acceptance(rows: list[Tender]) -> AcceptanceModel:
    groups = [title_key(row.title) for row in rows]
    y_public = np.asarray([label_for(row.code) for row in rows])
    splitter = GroupKFold(n_splits=5)
    oof_features = np.zeros((len(rows), len(ACCEPTANCE_FEATURES) + len(SUPPORTED_CODES)), dtype=np.float64)
    oof_top = np.zeros(len(rows), dtype=int)

    for train_idx, val_idx in splitter.split(rows, y_public, groups):
        fold_train = [rows[index] for index in train_idx]
        fold_val = [rows[index] for index in val_idx]
        fold_pipeline = fit(fold_train)
        with threadpool_limits(limits=2):
            raw_probs = fold_pipeline.predict_proba([row.title for row in fold_val])
        features, top_idx = _acceptance_features_from_probs(raw_probs, fold_pipeline.classes_)
        oof_features[val_idx] = features
        oof_top[val_idx] = top_idx

    y_ok = (np.asarray(SUPPORTED_CODES)[oof_top] == y_public).astype(int)
    with threadpool_limits(limits=2):
        meta = LogisticRegression(C=META_C, max_iter=500, random_state=42).fit(oof_features, y_ok)
    scalar_count = len(ACCEPTANCE_FEATURES)
    return AcceptanceModel(
        features=ACCEPTANCE_FEATURES,
        logit_clip=LOGIT_CLIP,
        entropy_clip=ENTROPY_CLIP,
        hard_other_veto=True,
        intercept=float(meta.intercept_[0]),
        coef=tuple(float(v) for v in meta.coef_[0][:scalar_count]),
        class_bias=tuple(float(v) for v in meta.coef_[0][scalar_count:]),
    )


def select_dual_threshold(
    truth: Sequence[str],
    predicted: Sequence[str],
    eligible: Sequence[bool],
    scores: Sequence[float],
    novel_mask: Sequence[bool],
) -> tuple[float | None, list[dict]]:
    curve = []
    first = None
    total = len(truth)
    novel_total = sum(1 for flag in novel_mask if flag)
    for step in range(THRESHOLD_GRID_STEPS + 1):
        threshold = round(step * THRESHOLD_STEP, 3)
        full_accepted = 0
        full_correct = 0
        full_oos = 0
        novel_accepted = 0
        novel_correct = 0
        for truth_code, pred_code, is_eligible, score, is_novel in zip(
            truth, predicted, eligible, scores, novel_mask, strict=True,
        ):
            if not is_eligible or score < threshold:
                continue
            full_accepted += 1
            is_correct = pred_code == truth_code
            if is_correct:
                full_correct += 1
            if truth_code == OTHER:
                full_oos += 1
            if is_novel:
                novel_accepted += 1
                if is_correct:
                    novel_correct += 1
        full_acc = full_correct / full_accepted if full_accepted else None
        novel_acc = novel_correct / novel_accepted if novel_accepted else None
        meets_dual = (
            full_accepted >= Q1_FULL_MIN_ACCEPTED
            and 100 * full_correct >= Q1_FULL_TARGET_PCT * full_accepted
            and novel_accepted >= Q1_NOVEL_MIN_ACCEPTED
            and 100 * novel_correct >= Q1_NOVEL_TARGET_PCT * novel_accepted
        )
        point = {
            "threshold": threshold,
            "accepted": full_accepted,
            "correct": full_correct,
            "accepted_accuracy": full_acc,
            "accepted_accuracy_wilson_95": wilson_interval(full_correct, full_accepted),
            "coverage": full_accepted / total if total else None,
            "manual_review": total - full_accepted,
            "accepted_outside_scope": full_oos,
            "novel_accepted": novel_accepted,
            "novel_correct": novel_correct,
            "novel_accepted_accuracy": novel_acc,
            "novel_accepted_accuracy_wilson_95": wilson_interval(novel_correct, novel_accepted),
            "novel_coverage": novel_accepted / novel_total if novel_total else None,
            "meets_accuracy_and_support_target": meets_dual,
        }
        curve.append(point)
        if first is None and meets_dual:
            first = threshold
    return first, curve


def _reorder_classes(classifier: LogisticRegression, target_classes: tuple[str, ...]):
    fitted = list(classifier.classes_)
    indices = [fitted.index(code) for code in target_classes]
    return classifier.coef_[indices], classifier.intercept_[indices]


def export_payload(
    pipeline: Pipeline,
    rows: list[Tender],
    categories: dict,
    acceptance: AcceptanceModel,
    threshold: float,
    classes: tuple[str, ...] = CLASSES,
) -> dict:
    digest = fingerprint(rows)
    vocabularies = [
        {
            "kind": kind,
            "terms": vectorizer.get_feature_names_out().tolist(),
            "idf": encode_f64(vectorizer.idf_),
        }
        for kind, vectorizer in pipeline["tfidf"].transformer_list
    ]
    labels = []
    for code in SUPPORTED_CODES:
        category = categories[code]
        if category.regime != "modern":
            raise ValueError(f"Expected a modern DNCP code: {code}")
        labels.append({"code": code, "label": category.label_en, "label_es": category.source_label})
    classifier = pipeline["model"]
    coef, intercept = _reorder_classes(classifier, classes)
    payload = {
        "schema": SCHEMA_VERSION,
        "training_sha256": digest,
        "preprocessing": PREPROCESSING,
        "threshold": threshold,
        "classes": list(classes),
        "categories": labels,
        "vocabularies": vocabularies,
        "intercept": intercept.tolist(),
        "coef_dtype": "f16",
        "coefficients": encode_f16(coef.T.ravel()),
        "acceptance": {
            "features": list(acceptance.features),
            "logit_clip": acceptance.logit_clip,
            "entropy_clip": acceptance.entropy_clip,
            "hard_other_veto": acceptance.hard_other_veto,
            "intercept": acceptance.intercept,
            "coef": list(acceptance.coef),
            "class_bias": list(acceptance.class_bias),
        },
    }
    policy_sha256 = compute_policy_sha256(payload)
    payload["policy_sha256"] = policy_sha256
    payload["version"] = f"dncp-tfidf-v{SCHEMA_VERSION}-{digest[:8]}-{policy_sha256[:8]}"
    return payload


def write_model(output: Path, payload: dict):
    write_gzip_artifact(output, json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode())


def _select_q1_threshold(model: Model, q1_rows: list[Tender], train_rows: list[Tender]) -> float:
    known = {title_key(row.title) for row in train_rows}
    novel_mask = [title_key(row.title) not in known for row in q1_rows]
    truth = [label_for(row.code) for row in q1_rows]
    decisions = [model.score_decision(row.title) for row in q1_rows]
    predicted = [
        decision["alternatives"][0]["code"] if decision["alternatives"] else OTHER
        for decision in decisions
    ]
    eligible = [bool(decision["alternatives"]) and decision["reason"] != "other" for decision in decisions]
    scores = [
        decision["acceptance_score"] if decision["acceptance_score"] is not None else 0.0
        for decision in decisions
    ]
    threshold, _ = select_dual_threshold(truth, predicted, eligible, scores, novel_mask)
    if threshold is None:
        raise ValueError("No Q1 threshold satisfied the dual precision and support criteria")
    return threshold


def verify_refit(model: Model, reference: Model) -> None:
    expected_prefix = f"dncp-tfidf-v{model.schema}-{model.training_sha256[:8]}"
    if (
        model.schema != reference.schema
        or not model.version.startswith(expected_prefix)
        or not reference.version.startswith(expected_prefix)
        or model.training_sha256 != reference.training_sha256
        or model.preprocessing != reference.preprocessing
        or model.classes != reference.classes
        or model.coef_dtype != reference.coef_dtype
        or model.threshold != reference.threshold
        or model.labels != reference.labels
        or model.source_labels != reference.source_labels
    ):
        raise ValueError("Refitted model metadata differs from the reference")
    for fitted, released in zip(model.vocabularies, reference.vocabularies, strict=True):
        if fitted.kind != released.kind or fitted.lookup != released.lookup:
            raise ValueError("Refitted model vocabulary differs from the reference")
        if not np.allclose(fitted.idf, released.idf, rtol=0, atol=REFIT_TOLERANCE):
            raise ValueError("Refitted term weights differ from the reference")
    coef_rtol = 2e-3 if model.coef_dtype == "f16" else 0.0
    coef_atol = 1e-4 if model.coef_dtype == "f16" else REFIT_TOLERANCE
    if (
        not np.allclose(model.intercept, reference.intercept, rtol=0, atol=REFIT_TOLERANCE)
        or not np.allclose(model.coefficients, reference.coefficients, rtol=coef_rtol, atol=coef_atol)
    ):
        raise ValueError("Refitted model coefficients differ from the reference")
    if model.acceptance is None or reference.acceptance is None:
        if model.acceptance != reference.acceptance:
            raise ValueError("Refitted acceptance policy differs from the reference")
        return
    if (
        model.acceptance.features != reference.acceptance.features
        or model.acceptance.hard_other_veto != reference.acceptance.hard_other_veto
        or model.acceptance.logit_clip != reference.acceptance.logit_clip
        or model.acceptance.entropy_clip != reference.acceptance.entropy_clip
        or not np.isclose(model.acceptance.intercept, reference.acceptance.intercept, rtol=0, atol=REFIT_TOLERANCE)
        or not np.allclose(model.acceptance.coef, reference.acceptance.coef, rtol=0, atol=REFIT_TOLERANCE)
        or not np.allclose(model.acceptance.class_bias, reference.acceptance.class_bias, rtol=0, atol=REFIT_TOLERANCE)
    ):
        raise ValueError("Refitted acceptance weights differ from the reference")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("data/tenders.csv.gz"))
    parser.add_argument("--categories", type=Path, default=Path("data/categories.csv"))
    parser.add_argument("--output", type=Path, default=MODEL_PATH)
    parser.add_argument("--reference", type=Path, help="verify that the fitted model matches this artifact")
    args = parser.parse_args()

    try:
        training = read_tenders(args.data, start=START, stop=THRESHOLD_START)
        q1 = read_tenders(args.data, start=THRESHOLD_START, stop=BACKTEST_START)
        categories = read_categories(args.categories)
        if missing := {row.code for row in training + q1 if row.code and row.code not in categories}:
            raise ValueError(f"Unknown DNCP categories: {', '.join(sorted(missing))}")
        if not q1:
            raise ValueError("Threshold cohort (Q1) is required to select the operating cutoff")
        pipeline = fit(training)
        acceptance = fit_acceptance(training)
        preliminary = prepare_model(export_payload(pipeline, training, categories, acceptance, 0.0))
        threshold = _select_q1_threshold(preliminary, q1, training)
        payload = export_payload(pipeline, training, categories, acceptance, threshold)
        portable = prepare_model(payload)
    except (csv.Error, KeyError, OSError, ValueError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")

    probes = [row.title for row in training[::max(1, len(training) // 50)]]
    probes.extend([
        "", "CAFÉ_MOLIDO", "reposición de equipos eléctrica", "a ñ 😀", "camiones\u001f4×4",
        "Adquisición de vehículos", "Adquisicio\u0301n de vehi\u0301culos",
        "ñ2025", "REF_2025", "AX-2025", "2025/2026", "4x4", "A4",
    ])
    coef_f16 = np.asarray(portable.coefficients, dtype=np.float64).reshape(-1, len(portable.classes)).T
    intercept = np.asarray(portable.intercept, dtype=np.float64)
    logits = pipeline["tfidf"].transform(probes) @ coef_f16.T + intercept[None, :]
    logits -= logits.max(axis=1, keepdims=True)
    exps = np.exp(logits)
    expected_probs = exps / exps.sum(axis=1, keepdims=True)
    np.testing.assert_allclose(
        [portable.scores(title)[0] for title in probes], expected_probs,
        rtol=0, atol=5e-13,
    )
    if args.reference:
        try:
            verify_refit(portable, load_model(args.reference))
        except (ValueError, OSError) as error:
            parser.exit(1, f"{parser.prog}: {error}\n")
        print(f"Refit matches {args.reference} within an absolute numeric tolerance of {REFIT_TOLERANCE:g}.")
    write_model(args.output, payload)
    counts = Counter(label_for(row.code) for row in training)
    print(f"{args.output} | {portable.version} | threshold={portable.threshold:.3f} | {len(training)} rows | {dict(sorted(counts.items()))}")


if __name__ == "__main__":
    main()
