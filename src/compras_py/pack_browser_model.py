"""Pack the pinned Float64 evaluation model for the browser."""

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

from .model import CLASSES, MODEL_PATH, Model, load_model, write_gzip_artifact


BROWSER_MODEL_PATH = Path("site/assets/model.f32.bin.gz")
MAGIC = b"CPM1"


def _float32_bytes(values: array) -> bytes:
    packed = array("f", values)
    if not all(isfinite(value) for value in packed):
        raise ValueError("Model weights cannot be represented as finite Float32 values")
    if sys.byteorder != "little":
        packed.byteswap()
    return packed.tobytes()


def pack_model(model: Model) -> bytes:
    metadata = {
        "schema": model.schema,
        "version": model.version,
        "training_sha256": model.training_sha256,
        "threshold": model.threshold,
        "classes": list(CLASSES),
        "categories": [
            {"code": code, "label": label, "label_es": model.source_labels[code]}
            for code, label in model.labels.items()
        ],
        "vocabularies": [
            {"kind": vocabulary.kind, "terms": list(vocabulary.lookup)}
            for vocabulary in model.vocabularies
        ],
        "intercept": model.intercept,
    }
    document = json.dumps(metadata, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    padding = b"\0" * (-len(document) % 4)
    # The aligned arrays follow the vocabulary order, then the row-major coefficients.
    return b"".join([
        MAGIC, pack("<I", len(document)), document, padding,
        *(_float32_bytes(vocabulary.idf) for vocabulary in model.vocabularies),
        _float32_bytes(model.coefficients),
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
