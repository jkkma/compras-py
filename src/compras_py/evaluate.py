"""Replay the development backtest or evaluate the frozen final quarter."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import re
import unicodedata
from collections import Counter

import numpy as np
from sklearn.metrics import classification_report, confusion_matrix, f1_score

from .data import (
    CATEGORIES_FILENAME, TENDERS_FILENAME, Tender, read_categories, read_manifest, read_tenders,
    sha256_file, verify_pinned_file,
)
from .model import (
    BACKTEST_START, CLASSES, FINAL_START, FINAL_STOP, MINIMUM_ACCEPTED, MODEL_PATH,
    OTHER, START, SUPPORTED_CODES, TARGET_ACCURACY, THRESHOLD, THRESHOLD_START,
    load_model,
)
from .train import fingerprint, fit, label_for


REFERENCE_THRESHOLD_COUNTS = {
    "q1_novel_rows": 888,
    "q1_accepted": 82,
    "q1_correct": 78,
}
REFERENCE_EVALUATION_COUNTS = {
    "q2": {
        "rows": 1497, "accepted": 189, "correct": 177, "in_scope": 391, "top1_correct": 353, "top3_correct": 386,
        "novel_rows": 1204, "novel_accepted": 102, "novel_correct": 96,
    },
    "q3": {
        "rows": 2726, "accepted": 292, "correct": 269, "in_scope": 707, "top1_correct": 639, "top3_correct": 699,
        "novel_rows": 2277, "novel_accepted": 200, "novel_correct": 183,
    },
}
KEYWORDS = {
    "15000000": ("combustible", "gasoil", "nafta", "lubricante"),
    "25000000": ("vehiculo", "camioneta", "neumatico", "repuestos para vehiculos"),
    "43000000": ("computadora", "notebook", "tecnologia de informacion", "servidor"),
    "44000000": ("insumos de oficina", "toner", "utiles de oficina", "articulos de oficina"),
    "50000000": ("insumos alimenticios", "viveres", "productos alimenticios", "leche"),
    "73000000": ("mantenimiento de maquinarias", "reparacion de maquinaria", "mantenimiento industrial"),
    "76000000": ("limpieza", "fumigacion", "aseo", "desinfeccion"),
    "78000000": ("transporte", "flete", "correo", "mensajeria"),
    "90000000": ("alimentacion", "catering", "alojamiento", "refrigerio"),
}
ERROR_TITLE_TRANSLATIONS = {
    "Adquisición de Servicios de Catering y Ceremonial":
        "Procurement of catering and ceremonial services",
    ("Adquisición de Fotocopiadoras, Proyectores, Relojes Biométricos, Switches, "
     "Monitores y Licencias de Software Ofimático - Ad Referendum"):
        ("Procurement of photocopiers, projectors, biometric time clocks, network switches, "
         "monitors and office software licenses (subject to approval)"),
    "ADQUISICIÓN DE TINTAS Y TÓNER": "Procurement of ink and toner",
    "ADQUISICIÓN DE RELOJES BIOMÉTRICOS": "Procurement of biometric time clocks",
    "SERVICIO DE REACONDICIONAMIENTO DE SILO DE CEMENTO": "Reconditioning service for a cement silo",
    ("Servicios de Ceremonial para la LV Reunión de Ministros del Interior y Seguridad "
     "del MERCOSUR y Estados Asociados (RMIS)"):
        ("Ceremonial services for the 55th Meeting of Interior and Security Ministers of "
         "MERCOSUR and Associated States (RMIS)"),
    "CONSTRUCCIÓN DE MURALLA Y REJA EN LA ESCUELA BÁSICA N° 741 MCAL. FRANCISCO SOLANO LÓPEZ":
        "Construction of a wall and iron fence at Marshal Francisco Solano López Basic School No. 741",
    "Servicio de mudanza e instalación de equipos laboratoriales (Laboratorio de Fertilizantes)":
        "Relocation and installation of laboratory equipment (Fertilizer Laboratory)",
    "SERVICIOS CEREMONIALES - EVENTO RIAM": "Ceremonial services for the RIAM event",
    "ADQUISICIÓN DE CUBIERTAS , CÁMARAS,  PROTECTORES Y ACEITES":
        "Procurement of tires, inner tubes, tire liners and oils",
    "Adquisición de Productos Alimenticios": "Procurement of food products",
    "ADQUISICIÓN DE SELLOS E INSUMOS": "Procurement of stamps and supplies",
    "LPN N° 04/26 SERVICIO DE MANTENIMIENTO Y REPARACION DEL EDIFICIO CENTRAL DEL MTESS":
        "National public tender No. 04/26 for maintenance and repairs at the central MTESS building",
    "PROVISION Y COLOCACION DE ALFOMBRAS PARA EL TEATRO MUNICIPAL":
        "Supply and installation of carpet for the municipal theater",
    "ADQUISICIÓN DE ARTÍCULOS DE FERRETERIA": "Procurement of hardware supplies",
    "CONSTRUCCIÓN DE CERRAMIENTO PERIMETRAL METALICO EN EL PREDIO DE USO PUBLICO DE LA COMUNIDAD LA PALOMA":
        "Construction of a metal perimeter fence on public-use land in the La Paloma community",
}


def title_key(title: str) -> str:
    normalized = unicodedata.normalize("NFKD", title).casefold()
    normalized = "".join(character for character in normalized if not unicodedata.combining(character))
    without_year = re.sub(r"\b20\d{2}\b", " ", normalized)
    return " ".join(re.findall(r"\w+", without_year))


def novel_titles(rows: list[Tender], earlier: list[Tender]) -> np.ndarray:
    known = {title_key(row.title) for row in earlier}
    return np.asarray([title_key(row.title) not in known for row in rows], dtype=bool)


def keyword_prediction(title: str) -> str:
    text = title_key(title)
    matches = [
        code for code, terms in KEYWORDS.items()
        if any(re.search(rf"\b{re.escape(term)}s?\b", text) for term in terms)
    ]
    return matches[0] if len(matches) == 1 else OTHER


def wilson_interval(correct: int, accepted: int) -> list[float] | None:
    if not accepted:
        return None
    z = 1.959963984540054
    accuracy = correct / accepted
    divisor = 1 + z * z / accepted
    center = (accuracy + z * z / (2 * accepted)) / divisor
    margin = z * math.sqrt(accuracy * (1 - accuracy) / accepted + z * z / (4 * accepted**2)) / divisor
    return [max(0.0, center - margin), min(1.0, center + margin)]


def routing_counts(truth: np.ndarray, prediction: np.ndarray, accepted: np.ndarray) -> dict:
    count = int(accepted.sum())
    correct = int((truth[accepted] == prediction[accepted]).sum())
    accuracy = correct / count if count else None
    return {
        "accepted": count,
        "correct": correct,
        "accepted_accuracy": accuracy,
        "accepted_accuracy_wilson_95": wilson_interval(correct, count),
        "coverage": count / len(truth) if len(truth) else None,
        "manual_review": len(truth) - count,
        "accepted_outside_scope": int((accepted & (truth == OTHER)).sum()),
        "meets_accuracy_and_support_target": (
            count >= MINIMUM_ACCEPTED and accuracy is not None and accuracy >= TARGET_ACCURACY
        ),
    }


def benchmark(truth: np.ndarray, predictions: np.ndarray, accepted: np.ndarray) -> dict:
    correct = int((truth == predictions).sum())
    return {
        "rows": len(truth),
        "classification_correct": correct,
        "classification_accuracy": correct / len(truth) if len(truth) else None,
        "macro_f1": (
            float(f1_score(truth, predictions, labels=CLASSES, average="macro", zero_division=0))
            if len(truth) else None
        ),
        "routing": routing_counts(truth, predictions, accepted),
    }


def model_benchmark(
    truth: np.ndarray, predictions: np.ndarray, accepted: np.ndarray, ranked: np.ndarray,
) -> dict:
    metrics = benchmark(truth, predictions, accepted)
    in_scope = truth != OTHER
    top_three = int((ranked[in_scope] == truth[in_scope, None]).any(axis=1).sum())
    scope_count = int(in_scope.sum())
    if len(truth):
        categories = classification_report(truth, predictions, labels=CLASSES, output_dict=True, zero_division=0)
    else:
        categories = {code: {"precision": None, "recall": None, "f1-score": None, "support": 0} for code in CLASSES}
    by_suggested_class = {}
    for code in SUPPORTED_CODES:
        predicted_class = predictions == code
        by_suggested_class[code] = routing_counts(
            truth[predicted_class], predictions[predicted_class], accepted[predicted_class],
        )
    metrics.update(
        in_scope={
            "rows": scope_count,
            "top1_correct": int((truth[in_scope] == ranked[in_scope, 0]).sum()),
            "top3_correct": top_three,
            "top3_recall": top_three / scope_count if scope_count else None,
        },
        confusion_matrix=confusion_matrix(truth, predictions, labels=CLASSES).tolist(),
        by_class={code: categories[code] for code in CLASSES},
        by_suggested_class=by_suggested_class,
    )
    return metrics


def scores_for(model, rows: list[Tender]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    scored = [model.scores(row.title) for row in rows]
    values = np.asarray([scores for scores, _ in scored])
    has_features = np.asarray([known for _, known in scored], dtype=bool)
    top = np.asarray(CLASSES)[values.argmax(axis=1)]
    top[~has_features] = OTHER
    confidence = values.max(axis=1)
    confidence[~has_features] = 0
    top_three_indices = np.argsort(values[:, :-1], axis=1, kind="stable")[:, -1:-4:-1]
    ranked = np.asarray(SUPPORTED_CODES)[top_three_indices]
    ranked[~has_features] = ""
    return top, confidence, ranked


def known_threshold(
    truth: np.ndarray, predicted: np.ndarray, confidence: np.ndarray,
) -> tuple[float | None, list[dict]]:
    curve = []
    for step in range(101):
        threshold = step / 100
        mask = (predicted != OTHER) & (confidence >= threshold)
        curve.append({"threshold": threshold, **routing_counts(truth, predicted, mask)})
    first = next(
        (point["threshold"] for point in curve if point["meets_accuracy_and_support_target"]), None,
    )
    return first, curve


def report_errors(
    rows: list[Tender], truth: np.ndarray, predicted: np.ndarray, accepted: np.ndarray,
    confidence: np.ndarray, ranked: np.ndarray,
) -> list[dict]:
    masks = {
        "wrong_in_scope_acceptance": accepted & (predicted != truth) & (truth != OTHER),
        "outside_scope_acceptance": accepted & (truth == OTHER),
        "in_scope_missing_from_shortlist": (truth != OTHER) & ~(ranked == truth[:, None]).any(axis=1),
        "in_scope_sent_to_review": ~accepted & (truth != OTHER),
    }
    records = []
    used = set()
    by_score = np.argsort(-confidence, kind="stable")
    for kind, mask in masks.items():
        candidates = [index for index in by_score if mask[index] and index not in used]
        for index in candidates[:2]:
            row = rows[index]
            records.append({
                "kind": kind, "group_id": row.group_id, "date": row.date, "title": row.title,
                "title_en": ERROR_TITLE_TRANSLATIONS.get(row.title),
                "source_code": row.code or None, "expected": str(truth[index]),
                "prediction": str(predicted[index]), "score": float(confidence[index]),
                "shortlist": ranked[index][ranked[index] != ""].tolist(),
            })
            used.add(index)
    return records


def loaded_cohorts(path: Path, split: str) -> dict[str, list[Tender]]:
    cohorts = {
        "train": read_tenders(path, start=START, stop=THRESHOLD_START),
        "q1": read_tenders(path, start=THRESHOLD_START, stop=BACKTEST_START),
        "q2": read_tenders(path, start=BACKTEST_START, stop=FINAL_START),
    }
    if split == "q3":
        cohorts["q3"] = read_tenders(path, start=FINAL_START, stop=FINAL_STOP)
    seen = set()
    for name, rows in cohorts.items():
        if not rows:
            raise ValueError(f"Empty cohort: {name}")
        groups = {row.group_id for row in rows}
        if seen & groups:
            raise ValueError(f"Process group is shared across cohorts: {name}")
        seen.update(groups)
    return cohorts


def evaluate(path: Path, model_path: Path, category_path: Path, split: str) -> dict:
    cohorts = loaded_cohorts(path, split)
    train, q1, test = cohorts["train"], cohorts["q1"], cohorts[split]
    categories = read_categories(category_path)
    model = load_model(model_path)
    if model.training_sha256 != fingerprint(train):
        raise ValueError("Model training fingerprint differs from this data")
    if (
        model.labels != {code: categories[code].label_en for code in SUPPORTED_CODES}
        or model.source_labels != {code: categories[code].source_label for code in SUPPORTED_CODES}
    ):
        raise ValueError("Model categories differ from the frozen selector")
    if missing := {row.code for rows in cohorts.values() for row in rows if row.code and row.code not in categories}:
        raise ValueError(f"Unknown DNCP categories: {', '.join(sorted(missing))}")

    q1_labels = np.asarray([label_for(row.code) for row in q1])
    q1_novel = novel_titles(q1, train)
    q1_predictions, q1_scores, _ = scores_for(model, q1)
    q1_threshold, curve = known_threshold(q1_labels[q1_novel], q1_predictions[q1_novel], q1_scores[q1_novel])
    if q1_novel.any() and q1_threshold != THRESHOLD:
        raise ValueError(f"Threshold replay differs from the frozen cutoff: {q1_threshold}")

    truth = np.asarray([label_for(row.code) for row in test])
    earlier = train + q1
    if split == "q3":
        earlier += cohorts["q2"]
    unseen = novel_titles(test, earlier)
    predicted, scores, ranked = scores_for(model, test)
    accepted = (predicted != OTHER) & (scores >= THRESHOLD)

    simple = fit(train, word_and_char=False)
    q1_word = simple.predict_proba([row.title for row in q1])
    q1_word_threshold, _ = known_threshold(
        q1_labels[q1_novel], simple.classes_[q1_word.argmax(axis=1)][q1_novel], q1_word.max(axis=1)[q1_novel],
    )
    word = simple.predict_proba([row.title for row in test])
    word_top = simple.classes_[word.argmax(axis=1)]
    word_accepted = np.full(len(test), False)
    if q1_word_threshold is not None:
        word_accepted = (word_top != OTHER) & (word.max(axis=1) >= q1_word_threshold)
    majority = Counter(label_for(row.code) for row in train).most_common(1)[0][0]
    frequent_supported = [
        code for code, _ in Counter(label_for(row.code) for row in train if label_for(row.code) != OTHER).most_common(3)
    ]
    rules = np.asarray([keyword_prediction(row.title) for row in test])

    return {
        "schema": 2,
        "split": split,
        "window": {
            "start": BACKTEST_START if split == "q2" else FINAL_START,
            "stop_exclusive": FINAL_START if split == "q2" else FINAL_STOP,
        },
        "interpretation": "retrospective agreement with DNCP category codes in the frozen compiled records",
        "model_version": model.version,
        "training_sha256": model.training_sha256,
        "model_sha256": sha256_file(model_path),
        "data_sha256": sha256_file(path),
        "categories_sha256": sha256_file(category_path),
        "class_order": list(CLASSES),
        "scope_labels": model.labels,
        "cohort_counts": {name: len(rows) for name, rows in cohorts.items()},
        "threshold_selection": {
            "eligible_rows": int(q1_novel.sum()), "threshold": q1_threshold,
            "minimum_accepted": MINIMUM_ACCEPTED, "target_observed_accuracy": TARGET_ACCURACY,
            "selected": curve[round(100 * q1_threshold)] if q1_threshold is not None else None,
            "curve": curve,
        },
        "applied_threshold": model.threshold,
        "full_stream": model_benchmark(truth, predicted, accepted, ranked),
        "unseen_titles": model_benchmark(truth[unseen], predicted[unseen], accepted[unseen], ranked[unseen]),
        "baselines_full_stream": {
            "majority": {"label": majority, **benchmark(truth, np.full(len(test), majority), np.full(len(test), majority != OTHER))},
            "keyword_rules": benchmark(truth, rules, rules != OTHER),
            "word_tfidf": {"threshold": q1_word_threshold, **benchmark(truth, word_top, word_accepted)},
            "three_most_frequent": {
                "codes": frequent_supported,
                "in_scope_top3_correct": int(np.isin(truth, frequent_supported).sum()),
            },
        },
        "error_examples": report_errors(test, truth, predicted, accepted, scores, ranked),
    }


def verify_reference_counts(report: dict) -> None:
    split = report["split"]
    selected = report["threshold_selection"]
    if selected["threshold"] != THRESHOLD:
        raise ValueError(f"Threshold replay differs from the frozen cutoff: {selected['threshold']}")
    full = report["full_stream"]
    unseen = report["unseen_titles"]
    actual = {
        "q1_novel_rows": selected["eligible_rows"],
        "q1_accepted": selected["selected"]["accepted"],
        "q1_correct": selected["selected"]["correct"],
        "rows": full["rows"],
        "accepted": full["routing"]["accepted"],
        "correct": full["routing"]["correct"],
        "in_scope": full["in_scope"]["rows"],
        "top1_correct": full["in_scope"]["top1_correct"],
        "top3_correct": full["in_scope"]["top3_correct"],
        "novel_rows": unseen["rows"],
        "novel_accepted": unseen["routing"]["accepted"],
        "novel_correct": unseen["routing"]["correct"],
    }
    expected = REFERENCE_THRESHOLD_COUNTS | REFERENCE_EVALUATION_COUNTS[split]
    if actual != expected:
        differences = {name: (value, actual[name]) for name, value in expected.items() if value != actual[name]}
        raise ValueError(f"{split.upper()} replay differs from the reference counts: {differences}")


def verify_evaluation_artifacts(data_path: Path, category_path: Path, model_path: Path) -> None:
    manifest = read_manifest(data_path.parent)
    verify_pinned_file(data_path, manifest["derived"][TENDERS_FILENAME])
    verify_pinned_file(category_path, manifest["derived"][CATEGORIES_FILENAME])
    verify_pinned_file(model_path, manifest["evaluation"]["model"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--split", choices=("q2", "q3"), default="q2")
    parser.add_argument("--data", type=Path, default=Path("data/tenders.csv.gz"))
    parser.add_argument("--categories", type=Path, default=Path("data/categories.csv"))
    parser.add_argument("--model", type=Path, default=MODEL_PATH)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--verify", action="store_true", help="verify pinned artifacts and reference metric counts")
    args = parser.parse_args()
    try:
        if args.split == "q3" or args.verify:
            verify_evaluation_artifacts(args.data, args.categories, args.model)
        report = evaluate(args.data, args.model, args.categories, args.split)
        if args.verify:
            verify_reference_counts(report)
    except (KeyError, OSError, ValueError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    output = args.output or Path(f"reports/{args.split}.json")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    route = report["full_stream"]["routing"]
    print(f"{output} | {report['full_stream']['rows']} rows | {route['accepted']} accepted | {route['correct']} correct")


if __name__ == "__main__":
    main()
