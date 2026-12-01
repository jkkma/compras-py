"""Scoring and artifact format shared by the Python and browser demos."""

from __future__ import annotations

from array import array
import base64
from collections import Counter
from dataclasses import dataclass
import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import sys
from tempfile import NamedTemporaryFile
from unicodedata import normalize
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
LEGACY_THRESHOLD = 0.78
THRESHOLD = 0.855
TARGET_ACCURACY = 0.95
MINIMUM_ACCEPTED = 50
THRESHOLD_STEP = 0.005
THRESHOLD_GRID_STEPS = 200
Q1_FULL_MIN_ACCEPTED = 100
Q1_FULL_TARGET_PCT = 96
Q1_NOVEL_MIN_ACCEPTED = 50
Q1_NOVEL_TARGET_PCT = 95
MODEL_PATH = Path("data/model.json.gz")
SCHEMA_VERSION = 3
PREPROCESSING = "nfc_lower_accent_year_v1"
ACCEPTANCE_FEATURES = ("logit_p1", "p1", "p1_minus_p2", "p1_minus_p_other", "entropy")
POLICY_HASH_FIELDS = (
    "schema",
    "preprocessing",
    "classes",
    "categories",
    "vocabularies",
    "intercept",
    "coef_dtype",
    "coefficients",
    "acceptance",
    "threshold",
)
COEF_FORMATS = {"f16": ("e", 2), "f32": ("f", 4), "f64": ("d", 8)}

WORD_TOKEN = re.compile(r"\b\w\w+\b")
ACCENT_FOLD_TABLE = str.maketrans("áàâäéèêëíìîïóòôöúùûü", "aaaaeeeeiiiioooouuuu")
WORD_OR_NUMBER_TOKEN = re.compile(r"[^\W]+", re.UNICODE)
YEAR_TOKEN = re.compile(r"^20[0-9]{2}$")


def preprocess_title(title: str, preprocessing: str = PREPROCESSING) -> str:
    if preprocessing == "lower":
        return title.lower()
    normalized = normalize("NFC", title).lower()
    if preprocessing == "nfc_lower":
        return normalized
    if preprocessing != PREPROCESSING:
        raise ValueError(f"Unsupported preprocessing pipeline: {preprocessing}")
    folded = normalized.translate(ACCENT_FOLD_TABLE)
    stripped = WORD_OR_NUMBER_TOKEN.sub(
        lambda match: " " if YEAR_TOKEN.match(match.group(0)) else match.group(0),
        folded,
    )
    return " ".join(stripped.split())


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


def encode_f16(values) -> str:
    items = list(values)
    raw = struct.pack(f"<{len(items)}e", *items)
    return base64.b64encode(raw).decode("ascii")


def _decode_floats(encoded: str, count: int, dtype: str = "f64") -> array:
    if dtype not in COEF_FORMATS:
        raise ValueError(f"Unsupported float encoding: {dtype}")
    fmt, width = COEF_FORMATS[dtype]
    raw = base64.b64decode(encoded, validate=True)
    if len(raw) != count * width:
        raise ValueError("Invalid numeric array in model")
    values = array("d", struct.unpack(f"<{count}{fmt}", raw))
    if any(not math.isfinite(value) for value in values):
        raise ValueError("Invalid numeric array in model")
    return values


def _is_finite_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def compute_policy_sha256(payload: dict) -> str:
    canonical = {field: payload[field] for field in POLICY_HASH_FIELDS}
    encoded = json.dumps(
        canonical, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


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
class AcceptanceModel:
    features: tuple[str, ...]
    logit_clip: float
    entropy_clip: float
    hard_other_veto: bool
    intercept: float
    coef: tuple[float, ...]
    class_bias: tuple[float, ...]

    def score(self, probs_10: tuple[float, ...], best: int, second: int) -> float:
        p1 = probs_10[best]
        p2 = probs_10[second]
        p_other = probs_10[len(SUPPORTED_CODES)]
        clipped_p1 = min(max(p1, self.logit_clip), 1.0 - self.logit_clip)
        logit_p1 = math.log(clipped_p1 / (1.0 - clipped_p1))
        entropy = -math.fsum(
            prob * math.log(min(max(prob, self.entropy_clip), 1.0))
            for prob in probs_10
        )
        vector = (logit_p1, p1, p1 - p2, p1 - p_other, entropy)
        logit = (
            self.intercept
            + math.fsum(weight * value for weight, value in zip(self.coef, vector, strict=True))
            + self.class_bias[best]
        )
        if logit >= 0.0:
            return 1.0 / (1.0 + math.exp(-logit))
        exp_logit = math.exp(logit)
        return exp_logit / (1.0 + exp_logit)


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
    classes: tuple[str, ...] = CLASSES
    preprocessing: str = "lower"
    coef_dtype: str = "f64"
    policy_sha256: str | None = None
    acceptance: AcceptanceModel | None = None

    def scores(self, title: str) -> tuple[tuple[float, ...], bool]:
        """Apply the exact fitted TF-IDF, multinomial linear layer and softmax."""
        logits = list(self.intercept)
        text = preprocess_title(title, self.preprocessing)
        num_classes = len(self.classes)
        offset = 0
        has_features = False
        for vocabulary in self.vocabularies:
            for index, weight in vocabulary.weights(text):
                has_features = True
                base = (offset + index) * num_classes
                for position in range(num_classes):
                    logits[position] += weight * self.coefficients[base + position]
            offset += len(vocabulary.lookup)

        maximum = max(logits)
        exponentials = [math.exp(logit - maximum) for logit in logits]
        denominator = sum(exponentials)
        return tuple(value / denominator for value in exponentials), has_features

    def score_decision(self, title: str) -> dict:
        if not isinstance(title, str):
            raise TypeError("The title must be a string.")
        result = {
            "status": "review", "reason": "empty", "suggestion": None,
            "alternatives": [], "model_version": self.version, "acceptance_score": None,
        }
        if not title.strip():
            return result
        raw_scores, has_features = self.scores(title)
        if not has_features:
            result["reason"] = "unknown_text"
            return result

        supported_count = len(SUPPORTED_CODES)
        supported = raw_scores[:supported_count]
        p_other = math.fsum(raw_scores[supported_count:])
        probs_10 = (*supported, p_other)
        ranked = sorted(range(supported_count), key=lambda index: (supported[index], index), reverse=True)
        alternatives = [
            {"code": self.classes[index], "label": self.labels[self.classes[index]], "score": supported[index]}
            for index in ranked[:3]
        ]
        best = ranked[0]
        p1 = supported[best]
        if self.acceptance is not None:
            acceptance_score = self.acceptance.score(probs_10, best, ranked[1])
            vetoed = self.acceptance.hard_other_veto and (p_other > p1)
        else:
            acceptance_score = p1
            vetoed = p_other > p1

        result["alternatives"] = alternatives
        result["acceptance_score"] = acceptance_score
        if vetoed:
            result["reason"] = "other"
        elif acceptance_score < self.threshold:
            result["reason"] = "low_score"
        else:
            result.update(status="suggestion", reason="above_threshold", suggestion=alternatives[0])
        return result


def _parse_acceptance(raw: object) -> AcceptanceModel:
    if not isinstance(raw, dict):
        raise ValueError("Invalid acceptance policy in model")
    features = raw.get("features")
    logit_clip = raw.get("logit_clip")
    entropy_clip = raw.get("entropy_clip")
    hard_other_veto = raw.get("hard_other_veto")
    intercept = raw.get("intercept")
    coef = raw.get("coef")
    class_bias = raw.get("class_bias")
    if (
        features != list(ACCEPTANCE_FEATURES)
        or not _is_finite_number(logit_clip) or not (0.0 < logit_clip < 0.5)
        or not _is_finite_number(entropy_clip) or not (0.0 < entropy_clip < 1.0)
        or type(hard_other_veto) is not bool
        or not _is_finite_number(intercept)
        or not isinstance(coef, list) or len(coef) != len(ACCEPTANCE_FEATURES)
        or not all(_is_finite_number(v) for v in coef)
        or not isinstance(class_bias, list) or len(class_bias) != len(SUPPORTED_CODES)
        or not all(_is_finite_number(v) for v in class_bias)
    ):
        raise ValueError("Invalid acceptance parameters in model")
    return AcceptanceModel(
        features=tuple(features),
        logit_clip=float(logit_clip),
        entropy_clip=float(entropy_clip),
        hard_other_veto=hard_other_veto,
        intercept=float(intercept),
        coef=tuple(float(v) for v in coef),
        class_bias=tuple(float(v) for v in class_bias),
    )


def prepare_model(payload: dict) -> Model:
    if not isinstance(payload, dict):
        raise ValueError("Expected a model object")
    schema = payload.get("schema")
    if type(schema) is not int or schema not in (1, 2, SCHEMA_VERSION):
        raise ValueError("Unsupported model format")
    classes = payload.get("classes")
    if schema < 3:
        valid_classes = classes == list(CLASSES)
        valid_threshold = payload.get("threshold") == LEGACY_THRESHOLD
    else:
        valid_classes = (
            isinstance(classes, list)
            and all(isinstance(c, str) and c for c in classes)
            and len(set(classes)) == len(classes)
            and classes[:len(SUPPORTED_CODES)] == list(SUPPORTED_CODES)
            and OTHER in classes[len(SUPPORTED_CODES):]
        )
        threshold = payload.get("threshold")
        valid_threshold = _is_finite_number(threshold) and 0.0 <= float(threshold) <= 1.0
    if (
        not valid_classes
        or not valid_threshold
        or not isinstance(payload.get("version"), str)
        or not payload["version"]
        or not isinstance(payload.get("training_sha256"), str)
        or not payload["training_sha256"]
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

    if schema == 1:
        preprocessing = "lower"
        coef_dtype = "f64"
        policy_sha256 = None
        acceptance = None
    elif schema == 2:
        preprocessing = "nfc_lower"
        coef_dtype = "f64"
        policy_sha256 = None
        acceptance = None
    else:
        preprocessing = payload.get("preprocessing")
        coef_dtype = payload.get("coef_dtype")
        policy_sha256 = payload.get("policy_sha256")
        if (
            preprocessing != PREPROCESSING
            or coef_dtype not in COEF_FORMATS
            or not isinstance(policy_sha256, str)
            or not re.fullmatch(r"[0-9a-f]{64}", policy_sha256)
        ):
            raise ValueError("Unexpected v3 model metadata")
        acceptance = _parse_acceptance(payload["acceptance"])

    vocabularies = []
    for entry in payload["vocabularies"]:
        lookup = {term: index for index, term in enumerate(entry["terms"])}
        if not lookup or len(lookup) != len(entry["terms"]):
            raise ValueError("Invalid model vocabulary")
        idf = _decode_floats(entry["idf"], len(lookup), "f64")
        if any(value <= 0.0 for value in idf):
            raise ValueError("Invalid IDF weights in model")
        vocabularies.append(Vocabulary(entry["kind"], lookup, idf))
    if [item.kind for item in vocabularies] != ["word", "char"]:
        raise ValueError("Unexpected vectorizers")
    feature_count = sum(len(item.lookup) for item in vocabularies)
    raw_intercept = payload["intercept"]
    if (
        not isinstance(raw_intercept, list)
        or len(raw_intercept) != len(classes)
        or any(not _is_finite_number(value) for value in raw_intercept)
    ):
        raise ValueError("Invalid model intercept")
    intercept = tuple(float(value) for value in raw_intercept)
    coefficients = _decode_floats(payload["coefficients"], feature_count * len(classes), coef_dtype)
    if schema >= 3 and compute_policy_sha256(payload) != policy_sha256:
        raise ValueError("Model policy_sha256 does not match payload contents")

    return Model(
        payload["version"],
        payload["training_sha256"],
        float(payload["threshold"]),
        labels,
        source_labels,
        tuple(vocabularies),
        intercept,
        coefficients,
        schema=schema,
        classes=tuple(classes),
        preprocessing=preprocessing,
        coef_dtype=coef_dtype,
        policy_sha256=policy_sha256,
        acceptance=acceptance,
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
    decision = model.score_decision(title)
    return {
        key: decision[key]
        for key in ("status", "reason", "suggestion", "alternatives", "model_version")
    }
