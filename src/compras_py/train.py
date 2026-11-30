"""Fit the fixed CPU baseline and export a browser-compatible model."""

from __future__ import annotations

import argparse
from collections import Counter
import csv
import gzip
import hashlib
import json
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import FeatureUnion, Pipeline
from threadpoolctl import threadpool_limits

from .data import Tender, read_categories, read_tenders
from .model import (
    CLASSES, MODEL_PATH, OTHER, SCHEMA_VERSION, START, SUPPORTED_CODES, THRESHOLD,
    THRESHOLD_START, Model, encode_f64, load_model, prepare_model, preprocess_title,
)


REFIT_TOLERANCE = 1e-7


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


def fit(rows: list[Tender], *, word_and_char: bool = True) -> Pipeline:
    inputs = [("word", TfidfVectorizer(
        ngram_range=(1, 2), sublinear_tf=True, min_df=2, preprocessor=preprocess_title,
    ))]
    if word_and_char:
        inputs.append(("char", TfidfVectorizer(
            analyzer="char_wb", ngram_range=(3, 5), sublinear_tf=True, min_df=2,
            max_features=60_000, preprocessor=preprocess_title,
        )))
    pipeline = Pipeline([
        ("tfidf", FeatureUnion(inputs)),
        ("model", LogisticRegression(C=3.0, max_iter=500, random_state=42)),
    ])
    with threadpool_limits(limits=2):
        pipeline.fit([row.title for row in rows], [label_for(row.code) for row in rows])
    if tuple(pipeline.classes_) != CLASSES:
        raise ValueError("Training rows must cover all supported codes and manual review")
    return pipeline


def export_payload(pipeline: Pipeline, rows: list[Tender], categories: dict) -> dict:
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
    return {
        "schema": SCHEMA_VERSION,
        "version": f"dncp-tfidf-v{SCHEMA_VERSION}-{digest[:12]}",
        "training_sha256": digest,
        "threshold": THRESHOLD,
        "classes": list(CLASSES),
        "categories": labels,
        "vocabularies": vocabularies,
        "intercept": classifier.intercept_.tolist(),
        "coefficients": encode_f64(classifier.coef_.T.ravel()),
    }


def write_model(output: Path, payload: dict):
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=output.parent, prefix=f".{output.name}.", delete=False) as file:
        path = Path(file.name)
        try:
            with gzip.GzipFile(filename="", mode="wb", fileobj=file, mtime=0, compresslevel=9) as stream:
                stream.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode())
            file.close()
            path.chmod(0o644)
            path.replace(output)
        finally:
            path.unlink(missing_ok=True)


def verify_refit(model: Model, reference: Model) -> None:
    if (
        model.schema != reference.schema
        or model.version != reference.version
        or model.training_sha256 != reference.training_sha256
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
    if (
        not np.allclose(model.intercept, reference.intercept, rtol=0, atol=REFIT_TOLERANCE)
        or not np.allclose(model.coefficients, reference.coefficients, rtol=0, atol=REFIT_TOLERANCE)
    ):
        raise ValueError("Refitted model coefficients differ from the reference")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("data/tenders.csv.gz"))
    parser.add_argument("--categories", type=Path, default=Path("data/categories.csv"))
    parser.add_argument("--output", type=Path, default=MODEL_PATH)
    parser.add_argument("--reference", type=Path, help="verify that the fitted model matches this artifact")
    args = parser.parse_args()

    try:
        training = read_tenders(args.data, start=START, stop=THRESHOLD_START)
        categories = read_categories(args.categories)
        if missing := {row.code for row in training if row.code and row.code not in categories}:
            raise ValueError(f"Unknown DNCP categories: {', '.join(sorted(missing))}")
        pipeline = fit(training)
        payload = export_payload(pipeline, training, categories)
        portable = prepare_model(payload)
    except (csv.Error, KeyError, OSError, ValueError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    probes = [row.title for row in training[::max(1, len(training) // 50)]]
    probes.extend(["", "CAFÉ_MOLIDO", "reposición de equipos eléctrica", "a ñ 😀", "camiones\u001f4×4"])
    probes.extend(["Adquisición de vehículos", "Adquisicio\u0301n de vehi\u0301culos"])
    np.testing.assert_allclose(
        [portable.scores(title)[0] for title in probes], pipeline.predict_proba(probes),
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
    print(f"{args.output} | {portable.version} | {len(training)} rows | {dict(sorted(counts.items()))}")


if __name__ == "__main__":
    main()
