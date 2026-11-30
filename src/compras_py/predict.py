"""Show model suggestions for one Spanish tender title or for a CSV of titles."""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path
import sys
from unicodedata import normalize

from .model import MODEL_PATH, Model, load_model, suggest


BATCH_FIELDS = (
    "row", "title", "status", "reason", "suggested_code", "suggested_category",
    "score", "alternatives", "model_version",
)
TITLE_HEADERS = {"title", "titulo", "título"}


def csv_cell(value: str) -> str:
    """Prevent a submitted title from acting as a spreadsheet formula."""
    return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) else value


def predict_batch(model: Model, infile, outfile):
    reader = csv.reader(infile, strict=True)
    fields = next(reader, [])
    title_columns = [
        index for index, field in enumerate(fields) if normalize("NFC", field.strip()).lower() in TITLE_HEADERS
    ]
    if len(title_columns) != 1 or len(fields) != len(set(fields)):
        raise ValueError("The CSV must have unique headers and one title column (title, titulo, or título).")
    title_column = title_columns[0]

    output_rows = []
    for index, entry in enumerate(reader, start=2):
        entry = entry or [""]
        if len(entry) != len(fields):
            raise ValueError(f"Row {index} has the wrong number of columns.")
        title = entry[title_column]
        result = suggest(model, title)
        suggestion = result["suggestion"] or {}
        output_rows.append({
            "row": index, "title": csv_cell(title),
            "status": result["status"], "reason": result["reason"],
            "suggested_code": suggestion.get("code", ""),
            "suggested_category": suggestion.get("label", ""),
            "score": suggestion.get("score", ""),
            "alternatives": json.dumps(result["alternatives"], ensure_ascii=False),
            "model_version": result["model_version"],
        })
    writer = csv.DictWriter(outfile, fieldnames=BATCH_FIELDS)
    writer.writeheader()
    writer.writerows(output_rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("title", nargs="?", help="Spanish tender title")
    parser.add_argument(
        "--batch", type=Path, metavar="CSV",
        help="read titles from a title, titulo, or título column and write predictions to standard output",
    )
    parser.add_argument("--model", type=Path, default=MODEL_PATH)
    args = parser.parse_args()
    if (args.title is None) == (args.batch is None):
        parser.error("Enter a title or use --batch with a CSV file.")
    try:
        model = load_model(args.model)
        if args.batch is not None:
            with args.batch.open(encoding="utf-8-sig", newline="") as infile:
                predict_batch(model, infile, sys.stdout)
        else:
            print(json.dumps(suggest(model, args.title), ensure_ascii=False, indent=2))
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(2, f"Unable to process input. {error}\n")


if __name__ == "__main__":
    main()
