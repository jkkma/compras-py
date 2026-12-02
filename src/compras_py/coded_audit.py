"""Compare published DNCP classifications within one tender basket."""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence
from decimal import Context, Decimal, InvalidOperation, localcontext
from functools import cache
from math import isfinite
from pathlib import Path
import re
from typing import Any

from .data import CATEGORIES_FILENAME, Category, read_categories
from .prepare import TYPE_PREFIXES, category_lookup, normalized_label


DNCP_SCHEME = "catalogoNivel5DNCP"
MAX_DECIMAL_DIGITS = 10_000
DECIMAL = re.compile(r"[+-]?(?:([0-9]+)(?:\.([0-9]*))?|\.([0-9]+))(?:[Ee][+-]?[0-9]+)?")
SEGMENT_PREFIX = re.compile(r"[0-9]{2}")
NORMALIZED_PREFIXES = frozenset(map(normalized_label, TYPE_PREFIXES))
AuditFields = Mapping[str, Any] | None


@cache
def _default_metadata() -> tuple[dict[str, Category], dict[str, str]]:
    path = Path(__file__).resolve().parents[2] / "data" / CATEGORIES_FILENAME
    categories = read_categories(path if path.is_file() else Path("data") / CATEGORIES_FILENAME)
    return categories, category_lookup(categories)


def _text(value: object) -> str:
    if isinstance(value, str):
        return value.strip()
    if type(value) is int:
        return format(Decimal(value), "f")
    if type(value) is float and isfinite(value):
        shortest = str(value)
        if value.is_integer() and abs(value) < 1e21:
            return format(Decimal(shortest), "f").partition(".")[0]
        return shortest
    return ""


def _archive_category(header: Mapping[str, Any], categories: Mapping[str, Category],
                      source_labels: Mapping[str, str]) -> str | None:
    detail = normalized_label(_text(header.get("archiveDetail")))
    detail_code = source_labels.get(detail)
    if detail_code is None:
        prefix, separator, label = detail.partition(" - ")
        if separator and prefix in NORMALIZED_PREFIXES:
            detail_code = source_labels.get(label)
    explicit = _text(header.get("archiveCode"))
    if explicit and (explicit not in categories or (detail_code and detail_code != explicit)):
        return None
    return explicit or detail_code


def _names(category: Category | None) -> dict[str, str] | None:
    return {"es": category.source_label, "en": category.label_en} if category else None


def _item_segment(item: Mapping[str, Any], classification: dict[str, int]) -> str | None:
    scheme = _text(item.get("classificationScheme"))
    if not scheme:
        classification["missingSchemeCount"] += 1
    elif scheme != DNCP_SCHEME:
        classification["unknownSchemeCount"] += 1
    else:
        # Derive the Segment from the detailed catalog ID's first two ASCII digits.
        match = SEGMENT_PREFIX.match(_text(item.get("classificationId")))
        if match:
            return match[0] + "000000"
        classification["unusableIdCount"] += 1
    return None


def _winners(totals: Mapping[str, int | Decimal]) -> list[str]:
    highest = max(totals.values(), default=None)
    return sorted(code for code, value in totals.items() if value == highest)


def _archive_position(regime: str, item_count: int, unknown_count: int, archive_count: int | None,
                      count_winners: Sequence[str], archive_code: str | None) -> str:
    if not item_count or unknown_count:
        return "incomplete_item_classifications_or_no_items"
    if regime == "legacy":
        return "legacy_code_outside_modern_comparison"
    if regime != "modern":
        return "unmapped_or_missing_archive_code"
    if not archive_count:
        return "archive_segment_absent"
    if archive_count * 2 > item_count:
        return "strict_majority"
    if archive_code not in count_winners:
        return "minority"
    return "unique_plurality_no_majority" if len(count_winners) == 1 else "tied_plurality"


def _decimal_cell(raw: object, counts: dict[str, int], field: str) -> Decimal | None:
    token = _text(raw)
    if raw is None or (isinstance(raw, str) and not token):
        counts[f"{field}MissingCount"] += 1
        return None
    match = DECIMAL.fullmatch(token)
    if match and sum(len(digits or "") for digits in match.groups()) <= MAX_DECIMAL_DIGITS:
        try:
            value = Decimal(token)
        except InvalidOperation:
            pass
        else:
            # Bound input size before expanding decimal exponents. Accepted values keep every digit.
            if value.is_finite() and abs(value.as_tuple().exponent) <= MAX_DECIMAL_DIGITS:
                return value
    counts[f"{field}InvalidCount"] += 1
    return None


def _aggregate_values(lines: list[tuple[str, Decimal, Decimal]]) -> dict[str, Decimal]:
    min_exponent = MAX_DECIMAL_DIGITS * 2
    highest_digit = -min_exponent
    for _, quantity, unit_value in lines:
        quantity_parts, value_parts = quantity.as_tuple(), unit_value.as_tuple()
        exponent = quantity_parts.exponent + value_parts.exponent
        product_digits = len(quantity_parts.digits) + len(value_parts.digits)
        min_exponent = min(min_exponent, exponent)
        highest_digit = max(highest_digit, exponent + product_digits)
    # Include every product digit, the widest exponent gap, and potential carry from summing.
    precision = highest_digit - min_exponent + len(str(len(lines)))
    totals: dict[str, Decimal] = {}
    with localcontext(Context(prec=precision)):
        for code, quantity, unit_value in lines:
            totals[code] = totals.get(code, Decimal(0)) + quantity * unit_value
    return totals


def _decimal_string(value: Decimal) -> str:
    if not value:
        return "0"
    text = format(value, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def _estimated_values(lines: Sequence[tuple[AuditFields, str | None]], count_winners: list[str],
                      unknown_count: int) -> dict[str, Any]:
    counts = dict.fromkeys((
        "quantityMissingCount", "quantityInvalidCount", "quantityZeroCount", "quantityNegativeCount",
        "unitValueMissingCount", "unitValueInvalidCount", "unitValueNegativeCount", "currencyMissingCount",
    ), 0)
    currencies: set[str] = set()
    valued_lines = []
    for source, segment in lines:
        item = source or {}
        quantity = _decimal_cell(item.get("quantity"), counts, "quantity")
        unit_value = _decimal_cell(item.get("unitValue"), counts, "unitValue")
        currency = _text(item.get("currency"))
        if currency:
            currencies.add(currency)
        else:
            counts["currencyMissingCount"] += 1
        counts["quantityZeroCount"] += quantity == 0
        counts["quantityNegativeCount"] += quantity is not None and quantity < 0
        counts["unitValueNegativeCount"] += unit_value is not None and unit_value < 0
        if segment and quantity is not None and unit_value is not None:
            valued_lines.append((segment, quantity, unit_value))

    reasons = [reason for applies, reason in (
        (not lines, "no_items"),
        (unknown_count, "classification_incomplete"),
        (counts["quantityMissingCount"], "quantity_missing"),
        (counts["quantityInvalidCount"], "quantity_invalid"),
        (counts["unitValueMissingCount"], "unit_value_missing"),
        (counts["unitValueInvalidCount"], "unit_value_invalid"),
        (counts["currencyMissingCount"], "unit_currency_missing"),
        (len(currencies) > 1, "mixed_unit_currencies"),
    ) if applies]
    eligible = not reasons
    positive_quantity_eligible = eligible and not any(
        counts[field] for field in ("quantityZeroCount", "quantityNegativeCount", "unitValueNegativeCount")
    )
    totals = _aggregate_values(valued_lines) if eligible else {}
    winners = _winners(totals)
    changed = count_winners != winners if eligible else None
    return {
        "eligible": eligible, "ineligibleReasons": reasons,
        "currency": next(iter(currencies)) if len(currencies) == 1 else None,
        "totalsBySegment": {code: _decimal_string(total) for code, total in sorted(totals.items())},
        "winners": winners, "winnerSetChanged": changed,
        "positiveQuantityEligible": positive_quantity_eligible,
        "positiveQuantityWinnerSetChanged": changed if positive_quantity_eligible else None,
        **counts,
    }


def audit_coded_basket(audit_header: AuditFields, item_audits: Sequence[AuditFields],
                       segment_names: Mapping[str, dict[str, str]] | None = None, *,
                       categories: dict[str, Category] | None = None) -> dict[str, Any]:
    """Return the browser-compatible, deterministic coded audit for a single basket."""
    categories, source_labels = (
        _default_metadata() if categories is None else (categories, category_lookup(categories))
    )
    archive_code = _archive_category(audit_header or {}, categories, source_labels)
    category = categories.get(archive_code)
    regime = category.regime if category else "unmapped"

    classification = {"missingSchemeCount": 0, "unknownSchemeCount": 0, "unusableIdCount": 0}
    lines = [(item, _item_segment(item or {}, classification)) for item in item_audits]
    segments = Counter(segment for _, segment in lines if segment)
    item_count = len(lines)
    unknown_count = sum(classification.values())
    mixed = "confirmed" if len(segments) > 1 else "homogeneous" if item_count and not unknown_count else "unknown"
    count_winners = _winners(segments)
    archive_count = segments[archive_code] if regime == "modern" else None
    position = _archive_position(regime, item_count, unknown_count, archive_count, count_winners, archive_code)
    estimate = _estimated_values(lines, count_winners, unknown_count)
    names = segment_names or {}
    available = audit_header is not None or any(item is not None for item in item_audits)
    return {
        "status": "available" if available else "unavailable",
        "archivePosition": position, "archiveCode": archive_code, "archiveRegime": regime,
        "archiveItemCount": archive_count, "archiveNames": _names(category),
        "itemCount": item_count, "classifiedItemCount": item_count - unknown_count, "unknownItemCount": unknown_count,
        "classification": classification, "mixed": mixed,
        "segmentCounts": dict(sorted(segments.items())), "countWinners": count_winners,
        "value": estimate,
        "segmentNames": {
            code: _names(categories.get(code)) or names.get(code) or {"es": code, "en": code} for code in sorted(segments)
        },
        "flags": {
            "mixedConfirmed": mixed == "confirmed",
            "classificationIncomplete": unknown_count > 0,
            "archiveAbsent": position == "archive_segment_absent",
            "homogeneousDisagreement": mixed == "homogeneous" and position == "archive_segment_absent",
            "mixedOutsideComodes": mixed == "confirmed" and position in ("archive_segment_absent", "minority"),
            "quantityMissing": estimate["quantityMissingCount"] > 0,
            "valueEligible": estimate["eligible"],
            "positiveQuantityValueEligible": estimate["positiveQuantityEligible"],
            "valueWinnersChange": estimate["winnerSetChanged"] is True,
            "positiveQuantityValueWinnersChange": estimate["positiveQuantityWinnerSetChanged"] is True,
        },
    }
