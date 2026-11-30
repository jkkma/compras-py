"""Scoring and artifact format shared by the Python and browser demos."""

from __future__ import annotations

import base64
from collections import Counter
from dataclasses import dataclass
import gzip
import json
import math
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from unicodedata import normalize
from array import array
import zlib


SUPPORTED_CODES = (
    "15000000", "25000000", "43000000", "44000000", "50000000",
    "73000000", "76000000", "78000000", "90000000",
)
OTHER = "MANUAL_REVIEW"
CLASSES = (*SUPPORTED_CODES, OTHER)
START = "2025-01-01"
THRESHOLD_START = "2026-01-01"
BACKTEST_START = "2026-04-01"
FINAL_START = "2026-07-01"
FINAL_STOP = "2026-10-01"
THRESHOLD = 0.78
TARGET_ACCURACY = 0.95
MINIMUM_ACCEPTED = 50
MODEL_PATH = Path("data/model.json.gz")
SCHEMA_VERSION = 2

WORD_TOKEN = re.compile(r"\b\w\w+\b")


def preprocess_title(title: str) -> str:
    return normalize("NFC", title).lower()


def _word_terms(text: str):
    tokens = WORD_TOKEN.findall(text)
    yield from tokens
    for left, right in zip(tokens, tokens[1:]):
        yield f"{left} {right}"


def _char_terms(text: str):
    for token in text.split():
        word = f" {token} "
        for n in range(3, 6):
            yield from (word[offset:offset + n] for offset in range(max(1, len(word) - n + 1)))
            if n >= len(word):
                break


def encode_f64(values) -> str:
    buffer = array("d", values)
    if sys.byteorder != "little":
        buffer.byteswap()
    return base64.b64encode(buffer.tobytes()).decode("ascii")


def _decode_f64(encoded: str, count: int) -> array:
    values = array("d")
    values.frombytes(base64.b64decode(encoded, validate=True))
    if sys.byteorder != "little":
        values.byteswap()
    if len(values) != count or any(not math.isfinite(value) for value in values):
        raise ValueError("Invalid numeric array in model")
    return values


@dataclass(frozen=True)
class Vocabulary:
    kind: str
    lookup: dict[str, int]
    idf: array

    def weights(self, text: str):
        terms = _word_terms(text) if self.kind == "word" else _char_terms(text)
        counts = Counter(index for term in terms if (index := self.lookup.get(term)) is not None)
        weights = {
            index: (1 + math.log(count)) * self.idf[index] for index, count in counts.items()
        }
        length = math.sqrt(sum(value * value for value in weights.values()))
        if length:
            for index, value in weights.items():
                yield index, value / length


@dataclass(frozen=True)
class Model:
    version: str
    training_sha256: str
    threshold: float
    labels: dict[str, str]
    source_labels: dict[str, str]
    vocabularies: tuple[Vocabulary, ...]
    intercept: tuple[float, ...]
    coefficients: array
    schema: int = 1

    def scores(self, title: str) -> tuple[tuple[float, ...], bool]:
        """Apply the exact fitted TF-IDF, multinomial linear layer and softmax."""
        logits = list(self.intercept)
        text = preprocess_title(title) if self.schema >= 2 else title.lower()
        offset = 0
        has_features = False
        for vocabulary in self.vocabularies:
            for index, weight in vocabulary.weights(text):
                has_features = True
                base = (offset + index) * len(CLASSES)
                for position in range(len(CLASSES)):
                    logits[position] += weight * self.coefficients[base + position]
            offset += len(vocabulary.lookup)

        maximum = max(logits)
        exponentials = [math.exp(logit - maximum) for logit in logits]
        denominator = sum(exponentials)
        return tuple(value / denominator for value in exponentials), has_features


def prepare_model(payload: dict) -> Model:
    if not isinstance(payload, dict):
        raise ValueError("Expected a model object")
    schema = payload.get("schema")
    if type(schema) is not int or schema not in (1, SCHEMA_VERSION) or payload.get("classes") != list(CLASSES):
        raise ValueError("Unsupported model format")
    if (
        payload.get("threshold") != THRESHOLD
        or not isinstance(payload.get("version"), str)
        or not payload["version"]
        or not isinstance(payload.get("training_sha256"), str)
    ):
        raise ValueError("Unexpected model configuration")
    categories = payload["categories"]
    labels = {entry["code"]: entry["label"] for entry in categories}
    if [entry["code"] for entry in categories] != list(SUPPORTED_CODES) or any(
        not isinstance(label, str) or not label for label in labels.values()
    ):
        raise ValueError("Unexpected model categories")
    source_labels = {entry["code"]: entry.get("label_es", entry["label"]) for entry in categories}
    if any(not isinstance(label, str) or not label for label in source_labels.values()):
        raise ValueError("Invalid Spanish source labels in model")
    vocabularies = []
    for entry in payload["vocabularies"]:
        lookup = {term: index for index, term in enumerate(entry["terms"])}
        if not lookup or len(lookup) != len(entry["terms"]):
            raise ValueError("Invalid model vocabulary")
        vocabularies.append(Vocabulary(entry["kind"], lookup, _decode_f64(entry["idf"], len(lookup))))
    if [item.kind for item in vocabularies] != ["word", "char"]:
        raise ValueError("Unexpected vectorizers")
    feature_count = sum(len(item.lookup) for item in vocabularies)
    intercept = tuple(payload["intercept"])
    if len(intercept) != len(CLASSES) or any(not math.isfinite(value) for value in intercept):
        raise ValueError("Invalid model intercept")
    return Model(
        payload["version"], payload["training_sha256"], payload["threshold"], labels, source_labels,
        tuple(vocabularies), intercept,
        _decode_f64(payload["coefficients"], feature_count * len(CLASSES)),
        schema=schema,
    )


def load_model(path: Path = MODEL_PATH) -> Model:
    try:
        with gzip.open(path, "rt", encoding="utf-8") as stream:
            return prepare_model(json.load(stream))
    except KeyError as error:
        raise ValueError(f"{path}: missing model field {error.args[0]!r}") from error
    except (EOFError, OverflowError, TypeError, ValueError, zlib.error) as error:
        raise ValueError(f"{path}: invalid model ({error})") from error


def write_gzip_artifact(path: Path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False) as file:
        temporary = Path(file.name)
        try:
            with gzip.GzipFile(filename="", mode="wb", fileobj=file, mtime=0, compresslevel=9) as stream:
                stream.write(payload)
            file.close()
            temporary.chmod(0o644)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def suggest(model: Model, title: str) -> dict:
    if not isinstance(title, str):
        raise TypeError("The title must be a string.")
    result = {
        "status": "review", "reason": "empty", "suggestion": None,
        "alternatives": [], "model_version": model.version,
    }
    if not title.strip():
        return result
    scores, has_features = model.scores(title)
    if not has_features:
        result["reason"] = "unknown_text"
        return result
    ranked = sorted(
        range(len(SUPPORTED_CODES)), key=lambda index: (scores[index], index), reverse=True
    )
    alternatives = [
        {"code": CLASSES[index], "label": model.labels[CLASSES[index]], "score": scores[index]}
        for index in ranked[:3]
    ]
    winner = max(range(len(CLASSES)), key=scores.__getitem__)
    result["alternatives"] = alternatives
    if CLASSES[winner] == OTHER:
        result["reason"] = "other"
    elif scores[winner] < model.threshold:
        result["reason"] = "low_score"
    else:
        result.update(status="suggestion", reason="above_threshold", suggestion=alternatives[0])
    return result
