"""Refit and verify the frozen IT16 item models and mixed detector on the pinned pre-July bundle."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import gzip
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import unicodedata

import numpy as np
from scipy.special import softmax
from scipy.sparse import hstack
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import SGDClassifier
from sklearn.model_selection import GroupKFold
from threadpoolctl import threadpool_limits

from .data import Tender, read_categories, title_key
from .item_model import (
    ASSET_PATHS, DESC_N, ITEM_CLASSES, ITEM_MANIFEST_PATH, MANIFEST_VERSION, MIXED_FEATURES, THRESHOLDS,
    RELEASE_MANIFEST_SHA256, TITLE_CLASSES, MixedDetector, asset_record, decode_it16, encode_it16, mixed_features,
    score_matrix,
)
from .item_prepare import (
    COHORTS, EDGES, PreparedItems, context_matrix, description_matrix, known_parties, prepare, runtime_versions,
    sha256_file,
)
from .model import MODEL_PATH, load_model
from .train import fingerprint, fit as fit_title_model


TITLE_VERSION = "dncp-tfidf-v3-0609862a-96ce158a"
TITLE_PYTHON_SHA256 = "f2c3fd49726db0282f0aa5fa2442822b9faea9b874454ea8bc41badf27136bfe"
TITLE_BROWSER_SHA256 = "d2b06655733657199b10421da0db3412a7e84dfcb5fc852b8cc6f6a88060583e"
TITLE_BROWSER_PATH = Path("site/assets/model.f16.bin.gz")
CATEGORIES_SHA256 = "86baad409211338faaef41bce6a07114972c623e737e1a4e1632ce16a8567780"
FOLD_MAP_SHA256 = "1f98bc5e42e1e43ba1307bf799391276d78f7e4a4db4f5c114eeb5dc85dac657"
FROZEN_SHA256 = {
    "desc": "d46eb9ef572925c32dc7399026f19051c918d2a63d1be0ba66f512113b584c46",
    "context": "90d0811bf7df9f64a05d3ffe1c8120001ff5e63ed5d715e51587a07a4feaf264",
    "mixed": "be5b95ef70ac045edc0fef222a7c15133da68fcdcf91ff9a57e33b606118662f",
}
FIT_RUNTIME = {"numpy": "2.5.5", "python": "3.12.3", "scipy": "1.18.1", "sklearn": "1.7.2", "unicode": "15.0.0"}
ITEM_SETTINGS = {
    "loss": "log_loss", "penalty": "l2", "alpha": 3e-6, "learning_rate": "constant", "eta0": 0.075,
    "max_iter": 5, "tol": None, "shuffle": True, "random_state": 4105, "n_jobs": 6,
}
MIXED_SETTINGS = {
    "learning_rate": 0.08, "max_iter": 120, "max_leaf_nodes": 15, "min_samples_leaf": 25,
    "l2_regularization": 1.0, "early_stopping": False, "random_state": 42,
}

# Archival checksums retained verbatim in the original detector export metadata.
# These Phase 2 scratch artifacts are provenance. The refit uses the pinned bundle and title model.
FROZEN_MIXED_PROVENANCE = {
    "phase2_basketgate/benchmark.py": "83e5deef5d31689678c6089d28e77ed29938c1e1e8fcfbdb5df808fd4ab4c395",
    "phase2_basketgate/train_folds.json": FOLD_MAP_SHA256,
    "phase2_basketgate/q1_policy_lock.json": "f43881d937070d41101657d16873f42bd2d12590faa462b5dc04a79024076be1",
    "phase2_basketgate/title_features_train_oof_q1_q2.jsonl.gz": "cf25b17db89299414c02fd708f061646b3a6676d286e158aa95efee39e5df9dc",
    "phase2_itemfit/desc_train_oof.npz": "a20844b8b144471ee9cd2d574a8df1939f3ab4cddee622854af041dc0c218d92",
    "phase2_itemfit/item_desc.f16.bin.gz": FROZEN_SHA256["desc"],
    "repository/data/model.json.gz": TITLE_PYTHON_SHA256,
}


def json_bytes(value, *, pretty: bool = False) -> bytes:
    options = {"indent": 2} if pretty else {"separators": (",", ":")}
    return (json.dumps(value, ensure_ascii=False, allow_nan=False, **options) + "\n").encode()


def write_manifest(directory: Path, prepared: PreparedItems, categories_path: Path, browser_path: Path) -> dict:
    if sha256_file(categories_path) != CATEGORIES_SHA256:
        raise ValueError("Expected the pinned DNCP categories.csv")
    categories = read_categories(categories_path)
    assets = {}
    for key, filename in ASSET_PATHS.items():
        payload = (directory / filename).read_bytes()
        decoded = gzip.decompress(payload) if filename.endswith(".gz") else payload
        assets[key] = asset_record(filename, payload, decoded)
        if key in FROZEN_SHA256 and assets[key]["sha256"] != FROZEN_SHA256[key]:
            raise ValueError(f"Refitted {key} artifact differs from the frozen compressed bytes")
    browser = browser_path.read_bytes()
    title = asset_record(TITLE_BROWSER_PATH.name, browser, gzip.decompress(browser))
    if title["sha256"] != TITLE_BROWSER_SHA256:
        raise ValueError("Browser title asset differs from the pinned CPM2 file")
    manifest = {
        "version": MANIFEST_VERSION,
        "classes": list(ITEM_CLASSES),
        "segments": {
            code: {"es": categories[code].source_label, "en": categories[code].label_en}
            for code in ITEM_CLASSES
        },
        "thresholds": THRESHOLDS,
        "assets": assets,
        "provenance": prepared.audit() | {
            "titleBrowserAsset": title, "titleVersion": TITLE_VERSION, "titlePythonSha256": TITLE_PYTHON_SHA256,
            "categoriesSha256": CATEGORIES_SHA256, "foldMapSha256": FOLD_MAP_SHA256,
            "partyDirectoryWindow": {"start": EDGES[0], "stopExclusive": EDGES[1]},
        },
    }
    payload = json_bytes(manifest, pretty=True)
    if sha256(payload).hexdigest() != RELEASE_MANIFEST_SHA256:
        raise ValueError("Rebuilt item manifest differs from the frozen release")
    (directory / ITEM_MANIFEST_PATH.name).write_bytes(payload)
    return manifest


def make_folds(prepared: PreparedItems) -> tuple[dict[str, int], bytes]:
    rows = sorted(
        (row for row in prepared.tenders if row["cohort"] == "train"),
        key=lambda row: row["group_id"],
    )
    keys = np.asarray([title_key(row["title"]) for row in rows])
    folds = {}
    for fold, (_, heldout) in enumerate(GroupKFold(n_splits=5).split(rows, groups=keys)):
        folds.update((rows[i]["group_id"], fold) for i in heldout)
    payload = (json.dumps(folds, indent=2, sort_keys=True) + "\n").encode()
    return folds, payload


def fit_item(matrix, y) -> tuple[np.ndarray, np.ndarray]:
    start = time.monotonic()
    with threadpool_limits(limits=1):
        model = SGDClassifier(**ITEM_SETTINGS, average=len(y)).fit(matrix, y)
    count = len(ITEM_CLASSES)
    weights = np.zeros((matrix.shape[1], count), dtype="<f2")
    bias = np.full(count, -30.0, dtype="<f2")
    weights[:, model.classes_] = model.coef_.T
    bias[model.classes_] = model.intercept_
    if not np.isfinite(weights).all() or not np.isfinite(bias).all():
        raise ValueError("IT16 coefficients cannot be represented in Float16")
    print(f"Fitted {len(y):,} lines × {matrix.shape[1]:,} features in {time.monotonic() - start:.1f}s", flush=True)
    return weights, bias


def fit_item_route(route, prepared, desc, context, directory):
    train = prepared.cohort == 0
    train_desc = desc[prepared.description[train]]
    if route == "context":
        train_matrix = hstack([train_desc, context[prepared.tender[train]]], format="csr")
        del train_desc
    else:
        train_matrix = train_desc
    weights, bias = fit_item(train_matrix, prepared.y[train])
    del train_matrix
    if route == "desc":
        del train_desc
    raw = encode_it16(route, weights, bias)
    path = directory / ASSET_PATHS[route]
    path.write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
    if sha256_file(path) != FROZEN_SHA256[route]:
        raise ValueError(f"Refitted {route} asset differs from the frozen bytes")
    weights, bias = decode_it16(raw, route)
    results = {}
    for idx, split in enumerate(COHORTS[1:], 1):
        mask = prepared.cohort == idx
        matrix = desc[prepared.description[mask]]
        usable = matrix.getnnz(axis=1) > 0
        if route == "context":
            matrix = hstack([matrix, context[prepared.tender[mask]]], format="csr")
        top, conf, _ = score_matrix(matrix, weights, bias)
        results[split] = {"top": top, "conf": conf, "usable": usable}
    return results


def item_oof(prepared, desc, folds, directory):
    train = prepared.cohort == 0
    tender_fold = np.asarray([folds.get(row["group_id"], -1) for row in prepared.tenders], dtype=np.int8)
    fold_idx = tender_fold[prepared.tender[train]]
    x = desc[prepared.description[train]]
    usable = x.getnnz(axis=1) > 0
    y = prepared.y[train]
    top = np.full((len(y), 3), 255, dtype=np.uint8)
    conf = np.full(len(y), np.nan, dtype=np.float32)
    for fold in range(5):
        learn, heldout = fold_idx != fold, fold_idx == fold
        weights, bias = fit_item(x[learn], y[learn])
        top[heldout], conf[heldout], _ = score_matrix(x[heldout], weights.astype(np.float32), bias.astype(np.float32))
    if np.any(top == 255) or not np.isfinite(conf).all():
        raise ValueError("Incomplete description-model out-of-fold scores")
    path = directory / "desc_train_oof.npz"
    np.savez_compressed(path, top=top, conf=conf, usable=usable, fold=fold_idx)
    if sha256_file(path) != FROZEN_MIXED_PROVENANCE["phase2_itemfit/desc_train_oof.npz"]:
        raise ValueError("Description model out-of-fold predictions differ from the frozen archive")
    return {"top": top, "conf": conf, "usable": usable}


def title_oof(prepared, folds, path: Path):
    if sha256_file(path) != TITLE_PYTHON_SHA256:
        raise ValueError("Expected the pinned v3 title model")
    model = load_model(path)
    indices = [i for i, row in enumerate(prepared.tenders) if row["cohort"] == "train"]
    training = []
    for i in indices:
        row = prepared.tenders[i]
        training.append(Tender(
            row["group_id"], row["date"], row["release_date"], row["title"], prepared.tender_labels[i]["code"],
        ))
    if model.version != TITLE_VERSION or model.classes != TITLE_CLASSES or fingerprint(training) != model.training_sha256:
        raise ValueError("The v3 title model does not match the pinned 2025 title cohort")
    raw = np.zeros((len(prepared.tenders), len(TITLE_CLASSES)), dtype=np.float64)
    present = np.zeros(len(raw), dtype=bool)
    for fold in range(5):
        learn, heldout, heldout_indices = [], [], []
        for idx, tender in zip(indices, training, strict=True):
            if folds[tender.group_id] == fold:
                heldout.append(tender)
                heldout_indices.append(idx)
            else:
                learn.append(tender)
        pipeline = fit_title_model(learn)
        classifier = pipeline["model"]
        with threadpool_limits(limits=2):
            features = pipeline["tfidf"].transform([tender.title for tender in heldout])
            coef = classifier.coef_.astype(np.float16).astype(np.float64)
            raw[heldout_indices] = softmax(features @ coef.T + classifier.intercept_, axis=1)
        present[heldout_indices] = (features.getnnz(axis=1) > 0) & [bool(row.title.strip()) for row in heldout]
        print(f"Fitted title fold {fold + 1}/5", flush=True)
    for i, row in enumerate(prepared.tenders):
        if row["cohort"] != "train":
            raw[i], has_features = model.scores(row["title"])
            present[i] = bool(has_features and row["title"].strip())
    return raw, present


def assemble_mixed_features(prepared, title_scores, title_present, item_scores):
    features = np.empty((len(prepared.tenders), len(MIXED_FEATURES)), dtype=np.float64)
    used = np.empty(len(prepared.tenders), dtype=np.int32)
    for cohort, scores in item_scores.items():
        indices = np.asarray([i for i, row in enumerate(prepared.tenders) if row["cohort"] == cohort])
        sizes = np.asarray([prepared.tenders[i]["item_count"] for i in indices])
        if not np.array_equal(prepared.tender[prepared.cohort == COHORTS.index(cohort)], np.repeat(indices, sizes)):
            raise ValueError(f"Unexpected {cohort} basket grouping")
        split = sizes.cumsum()[:-1]
        features[indices], used[indices] = mixed_features(
            title_scores[indices], title_present[indices],
            np.split(scores["top"][:, 0], split), np.split(scores["conf"], split), np.split(scores["usable"], split),
        )
    return features, used


def choose_mixed_threshold(scores, eligible, truth):
    best = (0.0, 0.0, 0.0)
    for step in range(201):
        threshold = step * 5 / 1000
        positive = eligible & (scores >= threshold)
        tp = np.count_nonzero(positive & truth)
        fp = np.count_nonzero(positive & ~truth)
        fn = np.count_nonzero(~positive & truth)
        f1 = 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else 0.0
        precision = tp / (tp + fp) if tp + fp else 0.0
        best = max(best, (f1, precision, threshold))
    return best[2]


def mixed_payload(model, train_counts, threshold):
    trees = []
    for [tree] in model._predictors:
        nodes = []
        for node in tree.nodes:
            if node["is_categorical"]:
                raise ValueError("Unexpected categorical mixed detector split")
            if node["is_leaf"]:
                nodes.append([float(node["value"])])
            else:
                nodes.append([
                    int(node["feature_idx"]), float(node["num_threshold"]),
                    int(node["left"]), int(node["right"]), bool(node["missing_go_to_left"]),
                ])
        trees.append(nodes)
    return {
        "format": "phase2-mixed-hgb-v1",
        "estimator": "HistGradientBoostingClassifier",
        "fit_parameters": MIXED_SETTINGS,
        "fit_runtime": FIT_RUNTIME,
        "fit_counts": train_counts,
        "stages": {
            "fit_window": [EDGES[0], EDGES[1]],
            "fit_features": "Five shared 2025 group-held-out folds keyed by normalized tender title. "
                            "Fold-local title TF-IDF and decoded float16 title and item description weights.",
            "target": "At least two distinct recorded archive item segments.",
            "cutoff_calibration_window": [EDGES[1], EDGES[2]],
            "cutoff_source": "Phase 2 Q1 lock, maximum F1 then precision then higher 0.005-grid cutoff.",
            "inference_inputs": "Pinned v3 raw title probabilities and full 2025 description-only item model.",
            "output": "Standalone mixed alert when at least two item descriptions are usable and score >= threshold.",
        },
        "title_classes": TITLE_CLASSES,
        "item_classes": ITEM_CLASSES,
        "feature_order": MIXED_FEATURES,
        "minimum_usable_items": 2,
        "threshold": threshold,
        "baseline_logit": float(model._baseline_prediction[0, 0]),
        "tree_node_format": {
            "leaf": ["value"],
            "split": ["feature_index", "threshold_inclusive_left", "left_index", "right_index", "missing_goes_left"],
        },
        "trees": trees,
        "source_sha256": FROZEN_MIXED_PROVENANCE,
    }


def fit_mixed(prepared, title_scores, title_present, item_scores, directory):
    features, used = assemble_mixed_features(prepared, title_scores, title_present, item_scores)
    cohort = np.asarray([row["cohort"] for row in prepared.tenders])
    eligible = used >= 2
    learn = (cohort == "train") & eligible
    truth = np.asarray([label["is_mixed_basket"] for label in prepared.tender_labels], dtype=bool)
    with threadpool_limits(limits=2):
        model = HistGradientBoostingClassifier(**MIXED_SETTINGS).fit(features[learn], truth[learn])
        scores = np.zeros(len(cohort))
        scores[eligible] = model.predict_proba(features[eligible])[:, 1]
    q1 = cohort == "q1"
    threshold = choose_mixed_threshold(scores[q1], eligible[q1], truth[q1])
    if threshold != THRESHOLDS["mixed"]:
        raise ValueError("Refitted Q1 mixed cutoff differs from the frozen cutoff")
    counts = {"training_rows": int(learn.sum()), "mixed_targets": int(truth[learn].sum())}
    payload = json_bytes(mixed_payload(model, counts, threshold))
    path = directory / ASSET_PATHS["mixed"]
    with path.open("wb") as stream:
        with gzip.GzipFile(filename="", mode="wb", fileobj=stream, mtime=0) as compressed:
            compressed.write(payload)
            # Match the original TextIOWrapper flush before the gzip end marker.
            compressed.flush()
    if sha256_file(path) != FROZEN_SHA256["mixed"]:
        raise ValueError("Refitted mixed detector differs from the frozen bytes")
    q2 = cohort == "q2"
    decoded = MixedDetector.decode(payload)
    replay_scores, alerts = decoded.score_features(features[q2], eligible[q2])
    np.testing.assert_array_equal(replay_scores, scores[q2])
    if (
        sha256(replay_scores.astype("<f8").tobytes()).hexdigest()
        != "770057e5dbf5b17310c5b7604503915430deffdc0e26a029ed45b30a87ae65a2"
        or sha256(alerts.astype(np.uint8).tobytes()).hexdigest()
        != "c89f8b0a53b9cc111e1bee2aa7e423bac716b76d7fd39ea822d73f6ba6b3746e"
    ):
        raise ValueError("Q2 detector scores or alerts differ from the frozen ledger")
    actual = truth[q2]
    counts = {
        "tp": int((alerts & actual).sum()), "fp": int((alerts & ~actual).sum()),
        "fn": int((~alerts & actual).sum()), "tn": int((~alerts & ~actual).sum()),
    }
    if counts != {"tp": 600, "fp": 84, "fn": 112, "tn": 701}:
        raise ValueError("Q2 detector replay differs from frozen archive counts")
    return counts


def q1_item_cutoffs(prepared, results):
    # Use exact-description frequency only to derive the Q1 precision targets.
    normalized = [" ".join(unicodedata.normalize("NFKC", text).casefold().split()) for text in prepared.descriptions]
    train = prepared.cohort == 0
    votes = defaultdict(Counter)
    for idx, label in zip(prepared.description[train], prepared.y[train], strict=True):
        votes[normalized[idx]][label] += 1
    winner = {text: min(counts, key=lambda label: (-counts[label], label)) for text, counts in votes.items()}
    q1 = prepared.cohort == COHORTS.index("q1")
    truth = prepared.y[q1]
    group = prepared.tender[q1]
    exact = np.asarray([winner.get(normalized[i], -1) for i in prepared.description[q1]])
    weights = {"line": np.ones(len(group)), "tender": 1.0 / np.bincount(group)[group]}
    cutoffs = {}
    for weighting, w in weights.items():
        target = w[exact == truth].sum() / w[exact >= 0].sum()
        cutoffs[weighting] = {}
        for route, result in results.items():
            score = result["q1"]
            conf = score["conf"]
            correct = score["top"][:, 0] == truth
            usable = np.flatnonzero(score["usable"])
            ordered = usable[np.argsort(-conf[usable], kind="stable")]
            precision = np.cumsum(w[ordered] * correct[ordered]) / np.cumsum(w[ordered])
            boundary = np.r_[conf[ordered][:-1] != conf[ordered][1:], True]
            valid, = np.where(boundary & (precision + 1e-12 >= target))
            if not len(valid):
                raise ValueError(f"No {route} cutoff met the Q1 {weighting} precision target")
            cutoffs[weighting][route] = float(conf[ordered[valid[-1]]])
    expected = {
        "tender": {route: THRESHOLDS[route] for route in results},
        "line": {"desc": 0.8132444620132446, "context": 0.7133387327194214},
    }
    if cutoffs != expected:
        raise ValueError("Refitted Q1 item cutoffs differ from the frozen cutoffs")
    return cutoffs


def verify_q2_item_scores(prepared, results) -> dict:
    expected = {
        "desc": "6b5ac595340450dd46b739d94b928a23ed874c522dfcb54dc3433ad65aaa7447",
        "context": "ada53b83b363b78f7ad1ec6cf6afdb99e64843affc594cc2cf331a8f1563330c",
    }
    q2 = prepared.cohort == COHORTS.index("q2")
    truth = prepared.y[q2]
    summary = {}
    for route, result in results.items():
        scores = result["q2"]
        with BytesIO() as payload:
            np.savez_compressed(payload, **scores)
            if sha256(payload.getbuffer()).hexdigest() != expected[route]:
                raise ValueError(f"Q2 {route} ranks, scores or usability differ from the frozen archive")
        accepted = scores["usable"] & (scores["conf"] >= THRESHOLDS[route])
        correct = scores["top"][:, 0] == truth
        summary[route] = {
            "lines": len(truth),
            "top1": int((correct & scores["usable"]).sum()),
            "accepted": int(accepted.sum()),
            "acceptedCorrect": int((accepted & correct).sum()),
        }
    return summary


def reproduce(bundle, directory, title_model, categories, browser):
    if directory.exists() or directory.is_symlink():
        raise ValueError(f"Choose a fresh output directory: {directory}")
    if runtime_versions() != FIT_RUNTIME:
        raise ValueError(f"Exact refit requires the pinned runtime {FIT_RUNTIME}")
    prepared = prepare(bundle)
    folds, fold_bytes = make_folds(prepared)
    if sha256(fold_bytes).hexdigest() != FOLD_MAP_SHA256:
        raise ValueError("Recreated GroupKFold map differs from the frozen archive")
    print(f"Verified {len(prepared.y):,} bounded item rows and {len(prepared.tenders):,} tenders", flush=True)
    directory.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".compras-item-fit-", dir=directory.parent) as temporary:
        working = Path(temporary) / "assets"
        working.mkdir()
        descriptions = description_matrix(prepared)
        context = context_matrix(prepared)
        scores = {
            route: fit_item_route(route, prepared, descriptions, context, working)
            for route in ("desc", "context")
        }
        oof = item_oof(prepared, descriptions, folds, Path(temporary))
        del descriptions, context
        title_scores, title_present = title_oof(prepared, folds, title_model)
        cutoffs = q1_item_cutoffs(prepared, scores)
        mixed = fit_mixed(
            prepared, title_scores, title_present, {"train": oof, **scores["desc"]}, working,
        )
        q2 = verify_q2_item_scores(prepared, scores)
        (working / ASSET_PATHS["parties"]).write_bytes(json_bytes(known_parties(prepared.tenders)))
        manifest = write_manifest(working, prepared, categories, browser)
        if directory.exists() or directory.is_symlink():
            raise ValueError(f"Output directory was created during training: {directory}")
        working.rename(directory)
    return {"assets": manifest["assets"], "q1ItemCutoffs": cutoffs, "q2Items": q2, "q2Mixed": mixed}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, type=Path, help="directory of pinned predictor and label gzip files")
    parser.add_argument("--output-dir", required=True, type=Path, help="new directory for the verified asset set")
    parser.add_argument("--title-model", default=MODEL_PATH, type=Path)
    parser.add_argument("--categories", default=Path("data/categories.csv"), type=Path)
    parser.add_argument("--title-browser-model", default=TITLE_BROWSER_PATH, type=Path)
    args = parser.parse_args()
    try:
        summary = reproduce(args.bundle, args.output_dir, args.title_model, args.categories, args.title_browser_model)
    except (ValueError, OSError, KeyError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
