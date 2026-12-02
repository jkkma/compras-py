"""Validate and apply the frozen IT16 line-item classifiers and mixed detector."""

from __future__ import annotations

from dataclasses import dataclass
import gzip
import hashlib
import json
from math import copysign, log, sqrt
from pathlib import Path
import re
import struct
import unicodedata
import zlib

import numpy as np
from scipy.special import expit
from scipy.sparse import csr_matrix

from .model import CLASSES as TITLE_CLASSES, SUPPORTED_CODES


ITEM_MANIFEST_PATH = Path("site/assets/item-manifest.json")
RELEASE_MANIFEST_SHA256 = "0445976a6140d02c06f962c994a1446da733dbcdae6cf10841a8b42cc50819b2"
MANIFEST_VERSION = "dncp-item-review-v1"
ITEM_CLASSES = tuple(f"{prefix}000000" for prefix in (
    10, 11, 12, 13, 14, 15, 20, 21, 22, 23, 24, 25, 26, 27, 30, 31, 32, 39, 40, 41, 42,
    43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 60, 70, 71, 72, 73, 76,
    77, 78, 80, 81, 82, 83, 84, 85, 86, 90, 91, 92, 93, 95,
))
THRESHOLDS = {"desc": 0.9067816138267517, "context": 0.8614435791969299, "mixed": 0.59}
ASSET_PATHS = {
    "desc": "item-desc.f16.bin.gz",
    "context": "item-context.f16.bin.gz",
    "mixed": "mixed-detector.json.gz",
    "parties": "known-parties.json",
}
PARTY_FIELDS = ("buyer_id", "buyer_name", "proc_id", "proc_name")
DESC_N, TITLE_N, PARTY_N = 8192, 2048, 1024
TITLE_WEIGHT, PARTY_WEIGHT = 0.75, 0.35
WORD = re.compile(r"[a-z0-9]+")
MAX_TOKENS, MAX_WORD, MAX_COUNT = 80, 48, 16
SHA256 = re.compile(r"[0-9a-f]{64}")


def words(value: str) -> list[str]:
    folded = unicodedata.normalize("NFKD", value).lower()
    folded = "".join(ch for ch in folded if not unicodedata.category(ch).startswith("M"))
    return [word[:MAX_WORD] for word in WORD.findall(folded)[:MAX_TOKENS]]


def add_feature(counts: dict[int, int], text: str, dimension: int) -> None:
    digest = zlib.crc32(text.encode("ascii"))
    index = digest & (dimension - 1)
    counts[index] = counts.get(index, 0) + (-1 if digest >> 31 else 1)


def add_words(counts: dict[int, int], tokens: list[str], dimension: int, prefix: str, chars: bool) -> None:
    for i, word in enumerate(tokens):
        add_feature(counts, prefix + "w:" + word, dimension)
        if i:
            add_feature(counts, prefix + "b:" + tokens[i - 1] + " " + word, dimension)
        if chars:
            padded = "^" + word + "$"
            for width in (3, 4):
                for start in range(len(padded) - width + 1):
                    add_feature(counts, prefix + "c:" + padded[start:start + width], dimension)


def normalize(counts: dict[int, int], weight: float) -> tuple[list[int], list[float]]:
    indices = sorted(index for index, count in counts.items() if count)
    values = [
        copysign(1.0 + log(min(abs(counts[index]), MAX_COUNT)), counts[index]) for index in indices
    ]
    norm = sqrt(sum(value * value for value in values))
    return indices, [weight * value / norm for value in values]


def text_vector(value: str, dimension: int, weight: float = 1.0) -> tuple[list[int], list[float]]:
    counts: dict[int, int] = {}
    add_words(counts, words(value), dimension, "", True)
    return normalize(counts, weight)


def party_vector(tender: dict[str, str]) -> tuple[list[int], list[float]]:
    counts: dict[int, int] = {}
    for field in PARTY_FIELDS:
        tokens = words(tender[field])
        if field.endswith("_id"):
            if tokens:
                add_feature(counts, field + ":" + " ".join(tokens), PARTY_N)
        else:
            add_words(counts, tokens, PARTY_N, field + ":", False)
    return normalize(counts, PARTY_WEIGHT)


def it16_metadata(route: str) -> dict:
    if route not in ("desc", "context"):
        raise ValueError(f"Unknown IT16 route: {route}")
    title = TITLE_N if route == "context" else 0
    party = PARTY_N if route == "context" else 0
    return {
        "classes": list(ITEM_CLASSES), "variant": route, "features": DESC_N + title + party,
        "desc_dim": DESC_N, "title_dim": title, "party_dim": party,
        "title_weight": TITLE_WEIGHT, "party_weight": PARTY_WEIGHT,
        "max_tokens": MAX_TOKENS, "max_word": MAX_WORD, "max_count": MAX_COUNT,
        "party_fields": list(PARTY_FIELDS) if party else [],
        "feature_encoding": "itemfit-crc32-v1", "confidence": "normalized-sigmoid",
    }


def encode_it16(route: str, weights: np.ndarray, bias: np.ndarray) -> bytes:
    metadata = json.dumps(it16_metadata(route), ensure_ascii=True, separators=(",", ":"), sort_keys=True).encode()
    raw = b"IT16" + struct.pack("<I", len(metadata)) + metadata + b"\0" * (-len(metadata) % 4)
    raw += weights.astype("<f2", copy=False).tobytes() + bias.astype("<f2", copy=False).tobytes()
    return raw


def decode_it16(raw: bytes, route: str) -> tuple[np.ndarray, np.ndarray]:
    expected = it16_metadata(route)
    if len(raw) < 8 or raw[:4] != b"IT16":
        raise ValueError("Invalid IT16 model header")
    length, = struct.unpack_from("<I", raw, 4)
    offset = 8 + length + (-length % 4)
    if len(raw) != offset + 2 * (expected["features"] + 1) * len(ITEM_CLASSES):
        raise ValueError("Invalid IT16 model size")
    if json.loads(raw[8:8 + length]) != expected or any(raw[8 + length:offset]):
        raise ValueError("Invalid IT16 class order or feature layout")
    parameters = np.frombuffer(raw, dtype="<f2", offset=offset).astype(np.float32)
    if not np.isfinite(parameters).all():
        raise ValueError("Nonfinite IT16 weights")
    parameters = parameters.reshape(-1, len(ITEM_CLASSES))
    return parameters[:-1], parameters[-1]


def asset_record(path: str, payload: bytes, decoded: bytes) -> dict:
    return {
        "path": path,
        "bytes": len(payload),
        "sha256": hashlib.sha256(payload).hexdigest(),
        "decodedSha256": hashlib.sha256(decoded).hexdigest(),
    }


def load_manifest(path: Path = ITEM_MANIFEST_PATH) -> dict:
    manifest = json.loads(Path(path).read_bytes())
    if (
        not isinstance(manifest, dict)
        or manifest.get("version") != MANIFEST_VERSION
        or manifest.get("classes") != list(ITEM_CLASSES)
        or manifest.get("thresholds") != THRESHOLDS
    ):
        raise ValueError("Unexpected item manifest version, class order or policy")
    segments = manifest.get("segments", {})
    if not isinstance(segments, dict) or set(segments) != set(ITEM_CLASSES) or any(
        not isinstance(labels, dict) or set(labels) != {"es", "en"}
        or not all(isinstance(text, str) and text.strip() for text in labels.values())
        for labels in segments.values()
    ):
        raise ValueError("Invalid item segment labels")
    assets = manifest.get("assets", {})
    if not isinstance(assets, dict) or set(assets) != set(ASSET_PATHS) or any(
        not isinstance(assets[key], dict) or assets[key].get("path") != asset_path
        or type(assets[key].get("bytes")) is not int or assets[key]["bytes"] <= 0
        or any(
            not isinstance(assets[key].get(field), str) or not SHA256.fullmatch(assets[key][field])
            for field in ("sha256", "decodedSha256")
        )
        for key, asset_path in ASSET_PATHS.items()
    ):
        raise ValueError("Invalid item asset metadata")
    return manifest


def read_asset(manifest_path: Path, key: str) -> bytes:
    """Return an asset's verified decoded bytes."""
    manifest_path = Path(manifest_path)
    expected = load_manifest(manifest_path)["assets"][key]
    path = manifest_path.with_name(expected["path"])
    payload = path.read_bytes()
    if len(payload) != expected["bytes"] or hashlib.sha256(payload).hexdigest() != expected["sha256"]:
        raise ValueError(f"Compressed asset failed verification: {path}")
    raw = gzip.decompress(payload) if path.suffix == ".gz" else payload
    if hashlib.sha256(raw).hexdigest() != expected["decodedSha256"]:
        raise ValueError(f"Decoded asset failed verification: {path}")
    return raw


def score_matrix(
    matrix: csr_matrix, weights: np.ndarray, bias: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Score in Float32 using feature-major weights and stable class ordering."""
    top = np.empty((matrix.shape[0], 3), dtype=np.uint8)
    confidence = np.empty(matrix.shape[0], dtype=np.float32)
    logits = np.empty((matrix.shape[0], 3), dtype=np.float32)
    for start in range(0, matrix.shape[0], 8192):
        stop = min(start + 8192, matrix.shape[0])
        raw = matrix[start:stop] @ weights + bias
        rank = np.argsort(-raw, axis=1, kind="stable")[:, :3]
        sigmoid = expit(raw)
        indices = np.arange(len(rank))
        top[start:stop] = rank
        confidence[start:stop] = sigmoid[indices, rank[:, 0]] / sigmoid.sum(axis=1)
        logits[start:stop] = raw[indices[:, None], rank]
    return top, confidence, logits


@dataclass(frozen=True)
class ItemModel:
    route: str
    weights: np.ndarray
    bias: np.ndarray

    def predict(
        self, description: str, tender_title: str = "", buyer_id: str = "", buyer_name: str = "",
        procuring_entity_id: str = "", procuring_entity_name: str = "",
    ) -> dict:
        indices, values = text_vector(description, DESC_N)
        if not indices:
            return {"route": self.route, "codes": [], "confidence": None, "usable": False, "suggestion": None}
        if self.route == "context":
            tender = dict(zip(PARTY_FIELDS, (buyer_id, buyer_name, procuring_entity_id, procuring_entity_name)))
            title_indices, title_values = text_vector(tender_title, TITLE_N, TITLE_WEIGHT)
            party_indices, party_values = party_vector(tender)
            indices.extend(DESC_N + index for index in title_indices)
            indices.extend(DESC_N + TITLE_N + index for index in party_indices)
            values.extend(title_values)
            values.extend(party_values)
        matrix = csr_matrix(
            (np.asarray(values, dtype=np.float32), indices, [0, len(indices)]),
            shape=(1, len(self.weights)),
        )
        top, scores, logits = score_matrix(matrix, self.weights, self.bias)
        codes = [ITEM_CLASSES[index] for index in top[0]]
        score = float(scores[0])
        return {
            "route": self.route, "indices": top[0].tolist(), "codes": codes, "logits": logits[0].tolist(),
            "confidence": score, "usable": True, "suggestion": codes[0] if score >= THRESHOLDS[self.route] else None,
        }


def load_item_model(manifest_path: Path = ITEM_MANIFEST_PATH, route: str = "desc") -> ItemModel:
    if route not in ("desc", "context"):
        raise ValueError(f"Unknown IT16 route: {route}")
    return ItemModel(route, *decode_it16(read_asset(manifest_path, route), route))


def item_route(
    tender_title: str, buyer_id: str, buyer_name: str, procuring_entity_id: str, procuring_entity_name: str,
) -> str:
    """Use contextual scoring when all five text inputs are supplied."""
    return "context" if all(text.strip() for text in (
        tender_title, buyer_id, buyer_name, procuring_entity_id, procuring_entity_name,
    )) else "desc"


TITLE_FEATURES = ("logit_p1", "p1", "p1_minus_p2", "p1_minus_p_other", "entropy")
BASKET_FEATURES = (
    "log_total_items", "log_usable_items", "usable_share", "log_predicted_distinct",
    "modal_share", "runner_up_share", "modal_margin", "predicted_entropy",
    "same_segment_probability", "mean_item_confidence", "mean_modal_item_confidence",
    "title_best_share", "title_second_share", "title_matches_mode",
    "title_agrees_with_mode_probability", "title_eligible",
)
MIXED_FEATURES = (
    *TITLE_FEATURES, *(f"title_top_{code}" for code in SUPPORTED_CODES),
    *BASKET_FEATURES, *(f"modal_class_{code}" for code in SUPPORTED_CODES),
)


def _sum_in_order(values: np.ndarray) -> np.ndarray:
    # Explicit accumulation gives the same result for single-basket and batch calls.
    return np.add.accumulate(values, axis=1)[:, -1]


def basket_features(
    title_scores, title_present, observed, votes, confidence_sum,
) -> tuple[np.ndarray, np.ndarray]:
    """Calculate the shared feature contract from ordered model scores and item votes."""
    raw = np.asarray(title_scores, dtype=np.float64)
    title_present = np.asarray(title_present, dtype=bool)
    count = len(raw)
    rows = np.arange(count)
    title_order = len(SUPPORTED_CODES) - 1 - np.argsort(-raw[:, :-1][:, ::-1], axis=1, kind="stable")
    best, second = title_order[:, 0], title_order[:, 1]
    p1, p2, p_other = raw[rows, best], raw[rows, second], raw[:, -1]
    clipped = np.clip(p1, 1e-6, 1.0 - 1e-6)
    title_entropy = -_sum_in_order(raw * np.log(np.clip(raw, 1e-12, 1.0)))
    title_features = np.column_stack([
        np.log(clipped / (1.0 - clipped)),
        p1, p1 - p2, p1 - p_other, title_entropy, np.eye(len(SUPPORTED_CODES))[best],
    ])

    # Stable ranking preserves ascending item codes on equal vote count.
    used = votes.sum(axis=1)
    ranked = np.argsort(-votes, axis=1, kind="stable")
    mode_index, runner_index = ranked[:, 0], ranked[:, 1]
    mode_counts = votes[rows, mode_index]
    item_classes = np.asarray(ITEM_CLASSES)
    mode = np.where(used > 0, item_classes[mode_index], "")
    denominator = np.maximum(1, used)
    shares = votes / denominator[:, None]
    modal_share = shares[rows, mode_index]
    runner_share = shares[rows, runner_index]
    supported = np.asarray(SUPPORTED_CODES)
    title_top = np.where(title_present, supported[best], "")
    title_runner = np.where(title_present, supported[second], "")
    title_top_share = (shares * (item_classes == title_top[:, None])).sum(axis=1)
    title_runner_share = (shares * (item_classes == title_runner[:, None])).sum(axis=1)
    mode_by_title_class = mode[:, None] == supported
    title_mode_probability = (raw[:, :-1] * mode_by_title_class).sum(axis=1)
    basket_entropy = -_sum_in_order(shares * np.log(np.clip(shares, 1e-12, 1.0)))

    basket = np.column_stack([
        np.log1p(observed), np.log1p(used), used / np.maximum(1, observed),
        np.log1p((votes > 0).sum(axis=1)), modal_share, runner_share, modal_share - runner_share,
        basket_entropy, _sum_in_order(shares ** 2), _sum_in_order(confidence_sum) / denominator,
        confidence_sum[rows, mode_index] / np.maximum(1, mode_counts),
        title_top_share, title_runner_share, (title_top == mode) & (mode != ""),
        title_mode_probability, title_present & (p1 >= p_other), mode_by_title_class,
    ])
    return np.column_stack([title_features, basket]), used


def mixed_features(title_scores, title_present, item_top1, item_confidence, item_usable):
    """Construct detector inputs from CPM2 probabilities and IT16 description predictions."""
    raw = np.asarray(title_scores, dtype=np.float64)
    if raw.shape == (0,):
        raw = raw.reshape(0, len(TITLE_CLASSES))
    present = np.asarray(title_present, dtype=bool)
    count = len(raw)
    if raw.shape != (count, len(TITLE_CLASSES)) or present.shape != (count,):
        raise ValueError("Expected one ordered title score and feature flag per basket")
    observed = np.empty(count, dtype=np.int32)
    votes = np.zeros((count, len(ITEM_CLASSES)), dtype=np.int32)
    confidence_sum = np.zeros_like(votes, dtype=np.float64)
    for i, top, confidence, usable in zip(range(count), item_top1, item_confidence, item_usable, strict=True):
        if len(top) != len(confidence) or len(top) != len(usable):
            raise ValueError("Expected one prediction slot per line")
        observed[i] = len(top)
        selected = np.asarray(usable, dtype=bool)
        codes = np.asarray(top, dtype=np.intp)[selected]
        scores = np.asarray(confidence, dtype=np.float32)[selected].astype(np.float64)
        if np.any((codes < 0) | (codes >= len(ITEM_CLASSES))):
            raise ValueError("Unknown description-model segment index")
        if np.any(~np.isfinite(scores) | (scores < 0.0) | (scores > 1.0)):
            raise ValueError("Invalid usable-item confidence")
        np.add.at(votes[i], codes, 1)
        np.add.at(confidence_sum[i], codes, scores)
    return basket_features(raw, present, observed, votes, confidence_sum)


def _finite_number(value) -> bool:
    return type(value) in (int, float) and np.isfinite(value)


@dataclass(frozen=True)
class MixedDetector:
    baseline_logit: float
    trees: list[list[list]]

    @classmethod
    def decode(cls, raw: bytes) -> MixedDetector:
        model = json.loads(raw)
        if (
            not isinstance(model, dict)
            or model.get("format") != "phase2-mixed-hgb-v1"
            or model.get("item_classes") != list(ITEM_CLASSES)
            or model.get("title_classes") != list(TITLE_CLASSES)
            or model.get("feature_order") != list(MIXED_FEATURES)
            or model.get("minimum_usable_items") != 2
            or model.get("threshold") != THRESHOLDS["mixed"]
            or not _finite_number(model.get("baseline_logit"))
            or not isinstance(model.get("trees"), list)
            or len(model["trees"]) != 120
        ):
            raise ValueError("Invalid mixed detector metadata")
        for tree in model["trees"]:
            if not isinstance(tree, list) or not 1 <= len(tree) <= 29:
                raise ValueError("Invalid mixed detector tree")
            children = set()
            for index, node in enumerate(tree):
                if isinstance(node, list) and len(node) == 1 and _finite_number(node[0]):
                    continue
                if isinstance(node, list) and len(node) == 5:
                    feature, threshold, left, right, missing_left = node
                    if (
                        type(feature) is int and 0 <= feature < len(MIXED_FEATURES)
                        and _finite_number(threshold) and type(missing_left) is bool
                        and all(
                            type(child) is int and index < child < len(tree) and child not in children
                            for child in (left, right)
                        )
                        and left != right
                    ):
                        children.update((left, right))
                        continue
                raise ValueError("Invalid mixed detector node")
            if len(children) != len(tree) - 1:
                raise ValueError("Mixed detector tree has disconnected nodes")
        return cls(model["baseline_logit"], model["trees"])

    def score_features(self, features: np.ndarray, eligible: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        features = np.asarray(features, dtype=np.float64)
        eligible = np.asarray(eligible, dtype=bool)
        if features.shape != (len(eligible), len(MIXED_FEATURES)):
            raise ValueError("Invalid mixed detector feature shape")
        scores = np.zeros(len(eligible), dtype=np.float64)
        logits = []
        for row in features[eligible]:
            total = self.baseline_logit
            for tree in self.trees:
                node = tree[0]
                while len(node) > 1:
                    feature, threshold, left, right, missing_left = node
                    value = row[feature]
                    go_left = missing_left if np.isnan(value) else value <= threshold
                    node = tree[left if go_left else right]
                total += node[0]
            logits.append(total)
        scores[eligible] = expit(np.asarray(logits, dtype=np.float64))
        return scores, eligible & (scores >= THRESHOLDS["mixed"])

    def predict(self, title_scores, title_present, item_top1, item_confidence, item_usable):
        features, used = mixed_features(title_scores, title_present, item_top1, item_confidence, item_usable)
        return self.score_features(features, np.asarray(title_present, dtype=bool) & (used >= 2))


def load_mixed_detector(manifest_path: Path = ITEM_MANIFEST_PATH) -> MixedDetector:
    return MixedDetector.decode(read_asset(manifest_path, "mixed"))


def verify_release(manifest_path: Path = ITEM_MANIFEST_PATH) -> dict:
    """Check the exact release bytes, including the detector's title dependency."""
    if hashlib.sha256(manifest_path.read_bytes()).hexdigest() != RELEASE_MANIFEST_SHA256:
        raise ValueError("Item manifest differs from the frozen release")
    manifest = load_manifest(manifest_path)
    for key in ASSET_PATHS:
        read_asset(manifest_path, key)
    title = manifest["provenance"]["titleBrowserAsset"]
    compressed = (manifest_path.parent / title["path"]).read_bytes()
    if asset_record(title["path"], compressed, gzip.decompress(compressed)) != title:
        raise ValueError("Title model differs from the mixed detector's frozen dependency")
    return manifest


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Verify the frozen item reviewer release assets.")
    parser.add_argument("--manifest", type=Path, default=ITEM_MANIFEST_PATH)
    args = parser.parse_args()
    try:
        manifest = verify_release(args.manifest)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    print(f"{manifest['version']} | verified manifest, four item assets and the title dependency")
