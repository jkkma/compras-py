"""Pack the pinned evaluation model for compact browser loading."""

from __future__ import annotations

import argparse
from array import array
import gzip
import json
from math import isfinite
from pathlib import Path
from struct import pack
import sys
from zlib import error as ZlibError

from .model import COEF_FORMATS, MODEL_PATH, Model, load_model, write_gzip_artifact


BROWSER_MODEL_PATH = Path("site/assets/model.f16.bin.gz")
MAGIC_V1 = b"CPM1"
MAGIC_V2 = b"CPM2"


def _float_bytes(values, dtype: str) -> bytes:
    fmt, _ = COEF_FORMATS[dtype]
    items = list(values)
    if not all(isfinite(value) for value in items):
        raise ValueError(f"Model weights cannot be represented as finite {dtype} values")
    if dtype in ("f32", "f64"):
        typecode = "f" if dtype == "f32" else "d"
        packed = array(typecode, items)
        if not all(isfinite(value) for value in packed):
            raise ValueError(f"Model weights cannot be represented as finite {dtype} values")
        if sys.byteorder != "little":
            packed.byteswap()
        return packed.tobytes()
    return pack(f"<{len(items)}{fmt}", *items)


def pack_model(model: Model) -> bytes:
    base_metadata = {
        "schema": model.schema,
        "version": model.version,
        "training_sha256": model.training_sha256,
        "threshold": model.threshold,
        "classes": list(model.classes),
        "categories": [
            {"code": code, "label": label, "label_es": model.source_labels[code]}
            for code, label in model.labels.items()
        ],
        "vocabularies": [
            {"kind": vocabulary.kind, "terms": list(vocabulary.lookup)}
            for vocabulary in model.vocabularies
        ],
        "intercept": list(model.intercept),
    }
    if model.schema < 3:
        document = json.dumps(base_metadata, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        padding = b"\0" * (-len(document) % 4)
        # The aligned Float32 arrays follow the vocabulary order, then the row-major coefficients.
        return b"".join([
            MAGIC_V1, pack("<I", len(document)), document, padding,
            *(_float_bytes(vocabulary.idf, "f32") for vocabulary in model.vocabularies),
            _float_bytes(model.coefficients, "f32"),
        ])

    if model.acceptance is None or not model.policy_sha256:
        raise ValueError("Schema v3 browser packing requires acceptance parameters and policy_sha256")
    metadata = {
        **base_metadata,
        "policy_sha256": model.policy_sha256,
        "preprocessing": model.preprocessing,
        "coef_dtype": model.coef_dtype,
        "acceptance": {
            "features": list(model.acceptance.features),
            "logit_clip": model.acceptance.logit_clip,
            "entropy_clip": model.acceptance.entropy_clip,
            "hard_other_veto": model.acceptance.hard_other_veto,
            "intercept": model.acceptance.intercept,
            "coef": list(model.acceptance.coef),
            "class_bias": list(model.acceptance.class_bias),
        },
    }
    document = json.dumps(metadata, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    # Header is 8 bytes (magic + LE uint32 length); pad so the Float64 IDF section starts on an 8-byte boundary.
    padding = b"\0" * (-len(document) % 8)
    return b"".join([
        MAGIC_V2, pack("<I", len(document)), document, padding,
        *(_float_bytes(vocabulary.idf, "f64") for vocabulary in model.vocabularies),
        _float_bytes(model.coefficients, model.coef_dtype),
    ])


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=MODEL_PATH)
    parser.add_argument("--output", type=Path, default=BROWSER_MODEL_PATH)
    parser.add_argument("--verify", action="store_true", help="verify the packed content instead of writing")
    args = parser.parse_args()

    try:
        if args.model.resolve() == args.output.resolve():
            raise ValueError("Choose a different path for the browser model output")
        packed = pack_model(load_model(args.model))
        if args.verify:
            if gzip.decompress(args.output.read_bytes()) != packed:
                raise ValueError(f"{args.output} differs from the packed model")
        else:
            write_gzip_artifact(args.output, packed)
        print(f"{args.output} | {args.output.stat().st_size:,} compressed bytes")
    except (EOFError, OSError, ValueError, ZlibError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")


if __name__ == "__main__":
    main()
