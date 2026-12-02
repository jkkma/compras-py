"""Verify and prepare the four content-addressed, pre-July item development files."""

from __future__ import annotations

import argparse
from array import array
from collections import Counter, defaultdict
from dataclasses import dataclass
import gzip
import hashlib
import json
from pathlib import Path
import sys
import unicodedata

import numpy as np
import scipy
from scipy.sparse import csr_matrix, hstack
import sklearn

from .data import validate_date
from .item_model import DESC_N, ITEM_CLASSES, PARTY_FIELDS, PARTY_N, TITLE_N, TITLE_WEIGHT, party_vector, text_vector


TENDER_PREDICTORS = "tenders_predictors.jsonl.gz"
TENDER_LABELS = "tenders_labels_eval.jsonl.gz"
ITEM_PREDICTORS = "items_predictors.jsonl.gz"
ITEM_LABELS = "items_labels_eval.jsonl.gz"
SOURCE_SHA256 = {
    TENDER_PREDICTORS: "75bc9c426d4b0c3d177fc559b7ec432dfd9f51951a3c8f21c22aa0eac583c22b",
    TENDER_LABELS: "c480a35b4b56225ae7e91f3f3f7abe9b227f5cc667b35aa2e2d17dc9244b0508",
    ITEM_PREDICTORS: "5f0a341d2d92e0a03a31eb9312cfe6f8a3ee94138e6ea2d8be8e1522cf03357a",
    ITEM_LABELS: "b7d5d30408b58b7334eee366f0f398f3d1e4ef73c8a8534479d7c051fb792b08",
}
COHORTS = ("train", "q1", "q2")
EDGES = ("2025-01-01", "2026-01-01", "2026-04-01", "2026-07-01")
TENDER_COUNTS = {"train": 8734, "q1": 1234, "q2": 1497}
ITEM_COUNTS = {"train": 651818, "q1": 73806, "q2": 139467}
ITEM_ORDER_SHA256 = {
    "train": "fcdb766f27b285e60d967bb582e7f522ac8d6139fcf20e3eabbeffbaf2a7cf85",
    "q1": "7b94c9949ab121c2c6d8fa80e0bccabf6428c664209ccaa6c3f22bea2d8c8a77",
    "q2": "3e8ef5841d7c03b65cf918f7243fa72e295a68f9668424bdcac2ea5827d1a224",
}


def sha256_file(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def runtime_versions() -> dict:
    return {
        "numpy": np.__version__, "python": sys.version.split()[0], "scipy": scipy.__version__,
        "sklearn": sklearn.__version__, "unicode": unicodedata.unidata_version,
    }


def read_rows(path: Path):
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        for line in handle:
            yield json.loads(line)


def verify_bundle(bundle: Path) -> None:
    """Check every compressed input fingerprint before decompressing any rows."""
    for name, expected in SOURCE_SHA256.items():
        path = bundle / name
        if sha256_file(path) != expected:
            raise ValueError(f"{path}: differs from the pinned pre-July bundle")


def read_tender_rows(bundle: Path) -> tuple[list[dict], list[dict]]:
    predictors, labels = [], []
    seen = set()
    for pred, label in zip(read_rows(bundle / TENDER_PREDICTORS), read_rows(bundle / TENDER_LABELS), strict=True):
        cohort, group_id = pred["cohort"], pred["group_id"]
        index = COHORTS.index(cohort)
        publication = pred["date"]
        validate_date(publication, group_id)
        if (
            group_id in seen or not EDGES[index] <= publication < EDGES[index + 1]
            or (label["group_id"], label["cohort"], label["item_count"]) != (group_id, cohort, pred["item_count"])
        ):
            raise ValueError(f"Tender alignment or cohort error: {group_id}")
        seen.add(group_id)
        predictors.append({key: pred[key] for key in (
            "group_id", "cohort", "date", "release_date", "title", "item_count", *PARTY_FIELDS,
        )})
        labels.append({key: label[key] for key in ("code", "is_mixed_basket")})
    if Counter(row["cohort"] for row in predictors) != TENDER_COUNTS:
        raise ValueError("Unexpected bounded tender counts")
    return predictors, labels


@dataclass(frozen=True)
class PreparedItems:
    tenders: list[dict]
    tender_labels: list[dict]
    descriptions: list[str]
    description: np.ndarray
    tender: np.ndarray
    cohort: np.ndarray
    y: np.ndarray

    def audit(self) -> dict:
        return {
            "publicationWindow": {"start": EDGES[0], "stopExclusive": EDGES[-1]},
            "maxPublicationDate": max(row["date"] for row in self.tenders),
            "sourceSha256": SOURCE_SHA256,
            "tenderCohorts": TENDER_COUNTS,
            "itemCohorts": ITEM_COUNTS,
            "itemOrderSha256": ITEM_ORDER_SHA256,
            "uniqueDescriptions": len(self.descriptions),
            "runtime": runtime_versions(),
        }


def prepare(bundle: Path) -> PreparedItems:
    verify_bundle(bundle)
    tenders, tender_labels = read_tender_rows(bundle)
    group_index = {row["group_id"]: index for index, row in enumerate(tenders)}
    class_indices = {code: i for i, code in enumerate(ITEM_CLASSES)}
    descriptions: dict[str, int] = {}
    description, tender, cohort, y = array("i"), array("i"), array("B"), array("h")
    checksums = {cohort: hashlib.sha256() for cohort in COHORTS}
    counts = Counter()
    observed = [0] * len(tenders)
    for pred, label in zip(read_rows(bundle / ITEM_PREDICTORS), read_rows(bundle / ITEM_LABELS), strict=True):
        group_id, item_idx, split = pred["group_id"], pred["item_idx"], pred["cohort"]
        index = group_index[group_id]
        if (
            (label["group_id"], label["item_idx"], label["cohort"]) != (group_id, item_idx, split)
            or tenders[index]["cohort"] != split or observed[index] != item_idx
        ):
            raise ValueError(f"Item alignment error: {group_id} item {item_idx}")
        observed[index] += 1
        counts[split] += 1
        checksums[split].update(f"{group_id}\0{item_idx}\n".encode())
        description.append(descriptions.setdefault(pred["desc"], len(descriptions)))
        tender.append(index)
        cohort.append(COHORTS.index(split))
        code = class_indices.get(label["cls_seg"], -1)
        if label["cls_scheme"] != "catalogoNivel5DNCP" or code < 0:
            raise ValueError(f"Unknown bounded item segment: {group_id} item {item_idx}")
        y.append(code)
    if (
        counts != ITEM_COUNTS or observed != [row["item_count"] for row in tenders]
        or {key: value.hexdigest() for key, value in checksums.items()} != ITEM_ORDER_SHA256
    ):
        raise ValueError("Unexpected bounded item counts or order")
    return PreparedItems(
        tenders, tender_labels, list(descriptions), np.asarray(description), np.asarray(tender),
        np.asarray(cohort), np.asarray(y),
    )


def build_matrix(vectors, dimension: int) -> csr_matrix:
    data, indices, offsets = array("f"), array("i"), array("i", [0])
    for vector_indices, vector_data in vectors:
        data.extend(vector_data)
        indices.extend(vector_indices)
        offsets.append(len(indices))
    return csr_matrix(
        (np.asarray(data), np.asarray(indices), np.asarray(offsets)),
        shape=(len(offsets) - 1, dimension),
    )


def description_matrix(prepared: PreparedItems) -> csr_matrix:
    return build_matrix((text_vector(value, DESC_N) for value in prepared.descriptions), DESC_N)


def context_matrix(prepared: PreparedItems) -> csr_matrix:
    title = build_matrix(
        (text_vector(row["title"], TITLE_N, TITLE_WEIGHT) for row in prepared.tenders), TITLE_N,
    )
    party = build_matrix((party_vector(row) for row in prepared.tenders), PARTY_N)
    return hstack([title, party], format="csr")


def known_parties(tenders: list[dict]) -> dict:
    result = {}
    for prefix, key in (("buyer", "buyers"), ("proc", "procuringEntities")):
        votes = defaultdict(Counter)
        for tender in tenders:
            if tender["cohort"] != "train":
                continue
            party_id, name = tender[prefix + "_id"].strip(), tender[prefix + "_name"].strip()
            if party_id and name:
                votes[party_id][name] += 1
        chosen = [
            {"id": party_id, "name": min(names, key=lambda name: (-names[name], name))}
            for party_id, names in votes.items()
        ]
        result[key] = sorted(chosen, key=lambda party: (party["name"].casefold(), party["id"]))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, type=Path, help="directory of pinned predictor and label gzip files")
    args = parser.parse_args()
    try:
        print(json.dumps(prepare(args.bundle).audit(), indent=2))
    except (ValueError, OSError, KeyError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")


if __name__ == "__main__":
    main()
