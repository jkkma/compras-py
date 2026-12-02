import { CATEGORIES, TYPE_PREFIXES } from './coded-categories.mjs';

const DNCP_SCHEME = 'catalogoNivel5DNCP';
const MAX_DECIMAL_DIGITS = 10000;
const DECIMAL = /^([+-]?)(?:([0-9]+)(?:\.([0-9]*))?|\.([0-9]+))(?:[Ee]([+-]?[0-9]+))?$/;
const EDGE_WHITESPACE = /^[\p{White_Space}\u001c-\u001f]+|[\p{White_Space}\u001c-\u001f]+$/gu;

function cellText(value) {
  if (typeof value === 'string') return value.replace(EDGE_WHITESPACE, '');
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function labelKey(value) {
  return cellText(value).normalize('NFKC').toLowerCase().replaceAll('ß', 'ss')
    .replace(/[\p{White_Space}\u001c-\u001f]+/gu, ' ').replace(/^ | $/g, '');
}

const categories = new Map(CATEGORIES.map(([code, es, en, regime]) => [code, { es, en, regime }]));
const sourceLabels = new Map(CATEGORIES.map(([code, es]) => [labelKey(es), code]));
const typePrefixes = new Set(TYPE_PREFIXES.map(labelKey));

export function categoryNames(code) {
  const category = categories.get(code);
  return category ? { es: category.es, en: category.en } : null;
}

function archiveCategory(header) {
  const detail = labelKey(header?.archiveDetail);
  const separator = detail.indexOf(' - ');
  const suffixed = separator !== -1 && typePrefixes.has(detail.slice(0, separator))
    ? sourceLabels.get(detail.slice(separator + 3))
    : undefined;
  const detailCode = sourceLabels.get(detail) ?? suffixed;
  const explicit = cellText(header?.archiveCode);
  if (explicit && (!categories.has(explicit) || (detailCode && detailCode !== explicit))) return null;
  return explicit || detailCode || null;
}

function itemSegment(item, classification) {
  const scheme = cellText(item?.classificationScheme);
  if (!scheme) {
    classification.missingSchemeCount += 1;
  } else if (scheme !== DNCP_SCHEME) {
    classification.unknownSchemeCount += 1;
  } else {
    // The catalog ID can include digits at levels below the two-digit segment.
    const match = /^[0-9]{2}/.exec(cellText(item?.classificationId));
    if (match) return `${match[0]}000000`;
    classification.unusableIdCount += 1;
  }
  return null;
}

function winnersByCode(totals) {
  let largest = null;
  let winners = [];
  for (const [code, value] of totals) {
    if (largest === null || value > largest) {
      largest = value;
      winners = [code];
    } else if (value === largest) {
      winners.push(code);
    }
  }
  return winners.sort();
}

function archivePosition(regime, itemCount, unknownItemCount, archiveItemCount, countWinners, archiveCode) {
  if (!itemCount || unknownItemCount) return 'incomplete_item_classifications_or_no_items';
  if (regime === 'legacy') return 'legacy_code_outside_modern_comparison';
  if (regime !== 'modern') return 'unmapped_or_missing_archive_code';
  if (!archiveItemCount) return 'archive_segment_absent';
  if (archiveItemCount > itemCount / 2) return 'strict_majority';
  if (!countWinners.includes(archiveCode)) return 'minority';
  return countWinners.length === 1 ? 'unique_plurality_no_majority' : 'tied_plurality';
}

function decimalCell(value, counts, field) {
  const token = cellText(value);
  if (value == null || (typeof value === 'string' && !token)) {
    counts[`${field}MissingCount`] += 1;
    return null;
  }
  const match = DECIMAL.exec(token);
  if (match) {
    const [, sign, integer, decimalFraction, leadingFraction, exponent] = match;
    const fraction = decimalFraction ?? leadingFraction ?? '';
    const digits = (integer ?? '') + fraction;
    const scale = Number(exponent ?? 0) - fraction.length;
    // Bound input size before expanding decimal exponents. Accepted values keep every digit.
    if (digits.length <= MAX_DECIMAL_DIGITS && Math.abs(scale) <= MAX_DECIMAL_DIGITS) {
      return { coefficient: BigInt(sign + digits), scale };
    }
  }
  counts[`${field}InvalidCount`] += 1;
  return null;
}

function decimalString(coefficient, scale) {
  if (coefficient === 0n) return '0';
  const negative = coefficient < 0n;
  const digits = (negative ? -coefficient : coefficient).toString();
  if (scale >= 0) return (negative ? '-' : '') + digits + '0'.repeat(scale);
  const padded = digits.padStart(1 - scale, '0');
  const fraction = padded.slice(scale).replace(/0+$/, '');
  return (negative ? '-' : '') + padded.slice(0, scale) + (fraction ? `.${fraction}` : '');
}

function estimatedValues(lines, countWinners, unknownItemCount) {
  const counts = {
    quantityMissingCount: 0, quantityInvalidCount: 0, quantityZeroCount: 0, quantityNegativeCount: 0,
    unitValueMissingCount: 0, unitValueInvalidCount: 0, unitValueNegativeCount: 0, currencyMissingCount: 0,
  };
  const currencies = new Set();
  const valuedLines = [];
  let minScale = Infinity;
  for (const { item, segment } of lines) {
    const quantity = decimalCell(item?.quantity, counts, 'quantity');
    const unitValue = decimalCell(item?.unitValue, counts, 'unitValue');
    const currency = cellText(item?.currency);
    if (currency) currencies.add(currency);
    else counts.currencyMissingCount += 1;
    if (quantity?.coefficient === 0n) counts.quantityZeroCount += 1;
    if (quantity && quantity.coefficient < 0n) counts.quantityNegativeCount += 1;
    if (unitValue && unitValue.coefficient < 0n) counts.unitValueNegativeCount += 1;
    if (segment && quantity && unitValue) {
      const scale = quantity.scale + unitValue.scale;
      valuedLines.push({ segment, scale, quantity, unitValue });
      minScale = Math.min(minScale, scale);
    }
  }
  const ineligibleReasons = [
    [!lines.length, 'no_items'],
    [unknownItemCount, 'classification_incomplete'],
    [counts.quantityMissingCount, 'quantity_missing'],
    [counts.quantityInvalidCount, 'quantity_invalid'],
    [counts.unitValueMissingCount, 'unit_value_missing'],
    [counts.unitValueInvalidCount, 'unit_value_invalid'],
    [counts.currencyMissingCount, 'unit_currency_missing'],
    [currencies.size > 1, 'mixed_unit_currencies'],
  ].filter(([applies]) => applies).map(([, reason]) => reason);
  const eligible = ineligibleReasons.length === 0;
  const positiveQuantityEligible = eligible
    && !counts.quantityZeroCount && !counts.quantityNegativeCount && !counts.unitValueNegativeCount;
  const totals = new Map();
  if (eligible) {
    for (const { segment, scale, quantity, unitValue } of valuedLines) {
      const scaled = quantity.coefficient * unitValue.coefficient * 10n ** BigInt(scale - minScale);
      totals.set(segment, (totals.get(segment) ?? 0n) + scaled);
    }
  }
  const winnerSegments = winnersByCode(totals);
  const winnerSetChanged = eligible
    ? countWinners.length !== winnerSegments.length || countWinners.some((code, index) => code !== winnerSegments[index])
    : null;
  return {
    eligible, ineligibleReasons, currency: currencies.size === 1 ? currencies.values().next().value : null,
    totalsBySegment: Object.fromEntries([...totals].map(([code, value]) => [code, decimalString(value, minScale)])),
    winners: winnerSegments, winnerSetChanged, positiveQuantityEligible,
    positiveQuantityWinnerSetChanged: positiveQuantityEligible ? winnerSetChanged : null,
    ...counts,
  };
}

/** Compare published DNCP fields for one basket. All inputs and outputs are structured-clone data. */
export function auditCodedBasket(auditHeader, itemAudits, segmentNames = {}) {
  const classification = { missingSchemeCount: 0, unknownSchemeCount: 0, unusableIdCount: 0 };
  const counts = new Map();
  const lines = Array.from(itemAudits, item => {
    const segment = itemSegment(item, classification);
    if (segment) counts.set(segment, (counts.get(segment) ?? 0) + 1);
    return { item, segment };
  });
  const itemCount = lines.length;
  const unknownItemCount = classification.missingSchemeCount + classification.unknownSchemeCount
    + classification.unusableIdCount;
  const mixed = counts.size > 1 ? 'confirmed' : (itemCount && !unknownItemCount ? 'homogeneous' : 'unknown');
  const archiveCode = archiveCategory(auditHeader);
  const archiveRegime = categories.get(archiveCode)?.regime ?? 'unmapped';
  const archiveItemCount = archiveRegime === 'modern' ? (counts.get(archiveCode) ?? 0) : null;
  const countWinners = winnersByCode(counts);
  const position = archivePosition(archiveRegime, itemCount, unknownItemCount, archiveItemCount, countWinners, archiveCode);
  const value = estimatedValues(lines, countWinners, unknownItemCount);
  const segmentCounts = Object.fromEntries([...counts].sort(([first], [second]) => first < second ? -1 : 1));
  return {
    status: auditHeader != null || lines.some(({ item }) => item != null) ? 'available' : 'unavailable',
    archivePosition: position, archiveCode, archiveRegime, archiveItemCount,
    archiveNames: categoryNames(archiveCode),
    itemCount, classifiedItemCount: itemCount - unknownItemCount, unknownItemCount, classification,
    mixed, segmentCounts, countWinners, value,
    segmentNames: Object.fromEntries(Object.keys(segmentCounts).map(code => [
      code, categoryNames(code) ?? segmentNames?.[code] ?? { es: code, en: code },
    ])),
    flags: {
      mixedConfirmed: mixed === 'confirmed',
      classificationIncomplete: unknownItemCount > 0,
      archiveAbsent: position === 'archive_segment_absent',
      homogeneousDisagreement: mixed === 'homogeneous' && position === 'archive_segment_absent',
      mixedOutsideComodes: mixed === 'confirmed' && ['archive_segment_absent', 'minority'].includes(position),
      quantityMissing: value.quantityMissingCount > 0,
      valueEligible: value.eligible,
      positiveQuantityValueEligible: value.positiveQuantityEligible,
      valueWinnersChange: value.winnerSetChanged === true,
      positiveQuantityValueWinnersChange: value.positiveQuantityWinnerSetChanged === true,
    },
  };
}
