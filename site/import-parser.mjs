/**
 * Pure ES module for local item paste, long-form item CSV, and OCDS JSON parsing,
 * plus formula-safe CSV export builders. Zero DOM dependencies so it runs identically
 * in module Web Workers, browser main threads, and Node tests.
 *
 * Security / ML isolation guarantee:
 * - ML payloads (`basket.mlContext` and `item.ml`) contain ONLY allowlisted non-coded text
 *   and party identity fields (`title`, `buyerId`, `buyerName`, `procId`, `procName`,
 *   `description`).
 * - Coded catalog/header/quantity/price fields live exclusively under `basket.auditHeader`
 *   and `item.audit` and are never attached to ML objects.
 */

export const DEFAULT_MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB
export const DEFAULT_MAX_ITEMS = 25_000;
export const MAX_TEXT_LENGTH = 4_000;

const HEADER_ALIASES = {
  description: new Set([
    'description', 'descripcion', 'descripción', 'item_description', 'item',
    'linea', 'línea', 'detalle', 'compiledrelease/tender/items/0/description',
  ]),
  tenderId: new Set([
    'tender_id', 'group_id', 'basket_id', 'ocid', 'pac', 'id_licitacion',
    'id_licitación', 'id_convocatoria', 'open contracting id', 'compiledrelease/ocid',
  ]),
  itemId: new Set([
    'item_id', 'id', 'line_id', 'id_item', 'id_ítem', 'compiledrelease/tender/items/0/id',
  ]),
  title: new Set([
    'title', 'titulo', 'título', 'tender_title', 'titulo_convocatoria',
    'título_convocatoria', 'compiledrelease/tender/title',
  ]),
  buyerId: new Set([
    'buyer_id', 'id_comprador', 'compiledrelease/buyer/id',
  ]),
  buyerName: new Set([
    'buyer_name', 'buyer', 'comprador', 'entidad_compradora', 'compiledrelease/buyer/name',
  ]),
  procId: new Set([
    'procuring_entity_id', 'proc_id', 'uoc_id', 'id_uoc',
    'compiledrelease/tender/procuringentity/id',
  ]),
  procName: new Set([
    'procuring_entity_name', 'proc_name', 'procuring_entity', 'uoc',
    'entidad_convocante', 'compiledrelease/tender/procuringentity/name',
  ]),
  // Audit-only columns (never placed into mlContext or ml)
  archiveCode: new Set([
    'archive_code', 'tender_code', 'category_code', 'codigo_categoria', 'código_categoría', 'code',
  ]),
  archiveDetail: new Set([
    'archive_detail', 'main_procurement_category_details', 'categoria', 'categoría',
    'compiledrelease/tender/mainprocurementcategorydetails',
  ]),
  classificationId: new Set([
    'classification_id', 'catalog_code', 'codigo_catalogo', 'código_catálogo',
    'codigo_nivel_5', 'código_nivel_5', 'compiledrelease/tender/items/0/classification/id',
  ]),
  classificationScheme: new Set([
    'classification_scheme', 'scheme', 'esquema',
    'compiledrelease/tender/items/0/classification/scheme',
  ]),
  quantity: new Set([
    'quantity', 'cantidad', 'compiledrelease/tender/items/0/quantity',
  ]),
  unitValue: new Set([
    'unit_value', 'unit_val', 'precio_unitario', 'valor_unitario',
    'compiledrelease/tender/items/0/unit/value/amount',
  ]),
  currency: new Set([
    'currency', 'moneda', 'unit_currency',
    'compiledrelease/tender/items/0/unit/value/currency',
  ]),
};

const RAW_JSON_LEXEME = Symbol('rawJsonLexeme');
export const PRECISION_UNAVAILABLE_MARKER = 'PRECISION_UNAVAILABLE';

function asString(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && RAW_JSON_LEXEME in value) {
    if (value.unsafeNumericId) {
      throw Object.assign(
        new Error('Unsupported numeric identifier precision in this browser; convert large numeric IDs to JSON strings.'),
        { code: 'OCDS_UNSAFE_NUMERIC_ID' },
      );
    }
    return value.precisionUnavailable ? PRECISION_UNAVAILABLE_MARKER : value[RAW_JSON_LEXEME];
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function cleanField(value) {
  return asString(value).trim();
}

function verbatimId(value) {
  return asString(value);
}

export function decodeStrictUtf8(input, maxBytes = DEFAULT_MAX_FILE_BYTES) {
  if (typeof input === 'string') {
    return input;
  }
  const bytes = input instanceof ArrayBuffer
    ? new Uint8Array(input)
    : ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : null;
  if (!bytes) {
    throw Object.assign(new Error('Unsupported input payload.'), { code: 'INVALID_INPUT' });
  }
  if (bytes.byteLength > maxBytes) {
    throw Object.assign(
      new Error('The file exceeds the maximum supported size.'),
      { code: 'FILE_TOO_LARGE', maxBytes, actualBytes: bytes.byteLength },
    );
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw Object.assign(new Error('Save the file with UTF-8 encoding.'), { code: 'INVALID_UTF8' });
  }
}

/**
 * RFC 4180 CSV parser preserving quoted commas, escaped quotes, and multiline quoted cells.
 * Returns array of records (each record is string[]).
 * When `maxRecords` is finite, stops immediately once `rows.length > maxRecords`
 * so oversized inputs fail early without allocating all rows in memory.
 */
export function parseCsvRows(text, maxRecords = Infinity) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let closed = false;
  const source = text.replace(/^\uFEFF/, '');
  const pushRow = () => {
    if (rows.length >= maxRecords) {
      throw Object.assign(
        new Error('The file exceeds the maximum supported number of line items.'),
        { code: 'TOO_MANY_ITEMS', maxRecords },
      );
    }
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (quoted) {
      if (c === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
          closed = true;
        }
      } else {
        field += c;
      }
    } else if (closed) {
      if (c === ',') {
        row.push(field);
        field = '';
        closed = false;
      } else if (c === '\n' || c === '\r') {
        row.push(field);
        pushRow();
        field = '';
        closed = false;
        if (c === '\r' && source[i + 1] === '\n') i += 1;
      } else {
        throw Object.assign(new Error('There are characters after a closing quote.'), { code: 'CSV_SYNTAX' });
      }
    } else if (c === '"') {
      if (field !== '') {
        throw Object.assign(new Error('A quote appears in an invalid position.'), { code: 'CSV_SYNTAX' });
      }
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      row.push(field);
      pushRow();
      field = '';
      if (c === '\r' && source[i + 1] === '\n') i += 1;
    } else {
      field += c;
    }
  }
  if (quoted) {
    throw Object.assign(new Error('A quoted field is not closed.'), { code: 'CSV_SYNTAX' });
  }
  if (field !== '' || row.length || closed) {
    row.push(field);
    pushRow();
  }
  return rows;
}

export function normalizeMlContext(raw = {}) {
  return {
    title: cleanField(raw?.title),
    buyerId: cleanField(raw?.buyerId),
    buyerName: cleanField(raw?.buyerName),
    procId: cleanField(raw?.procId),
    procName: cleanField(raw?.procName),
  };
}

export function classifyContextStatus(mlContext) {
  const ctx = normalizeMlContext(mlContext);
  const vals = [ctx.title, ctx.buyerId, ctx.buyerName, ctx.procId, ctx.procName];
  const present = vals.filter(Boolean).length;
  if (present === 0) return 'none';
  if (present === 5) return 'complete';
  return 'partial_fallback';
}

/**
 * Parse multiline pasted item descriptions.
 * Keeps 1-based source line ordinals even if blank lines are skipped.
 * Preserves duplicate lines as distinct items.
 */
export function parseItemPaste(text, rawContext = {}, options = {}) {
  const maxItems = options.maxItems ?? DEFAULT_MAX_ITEMS;
  if (typeof text !== 'string') {
    return { ok: false, error: { code: 'INVALID_INPUT', messageKey: 'Enter at least one line item description.' } };
  }
  const mlContext = normalizeMlContext(rawContext);
  const rawLines = text.split(/\r\n|\n|\r/);
  const items = [];
  const warnings = [];
  let blankSkipped = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const desc = rawLines[i].trim();
    if (!desc) {
      blankSkipped += 1;
      continue;
    }
    if (items.length >= maxItems) {
      return {
        ok: false,
        error: {
          code: 'TOO_MANY_ITEMS',
          messageKey: 'The input exceeds the maximum supported number of line items.',
          detail: `${maxItems}`,
        },
      };
    }
    const sourceOrdinal = i + 1;
    items.push({
      rowKey: `paste:1#${sourceOrdinal}`,
      basketKey: 'paste:1',
      sourceOrdinal,
      sourceId: '',
      ml: { description: desc },
      audit: null,
    });
  }

  if (items.length === 0) {
    return {
      ok: false,
      error: { code: 'EMPTY_PASTE', messageKey: 'Enter at least one line item description.' },
    };
  }
  if (blankSkipped > 0 && rawLines.some(l => l.trim())) {
    warnings.push(`Skipped ${blankSkipped} blank line(s) while preserving original line numbers.`);
  }

  const basket = {
    basketKey: 'paste:1',
    sourceKind: 'paste',
    sourceLabel: mlContext.title || 'Pasted basket',
    sourceOrdinal: 1,
    mlContext,
    auditHeader: null,
    itemCount: items.length,
  };

  return { ok: true, baskets: [basket], items, warnings };
}

function mapCsvColumns(header) {
  const normalized = header.map(h => h.normalize('NFC').trim().toLowerCase());
  const mapped = {};
  for (const [role, aliases] of Object.entries(HEADER_ALIASES)) {
    const matches = [];
    for (let i = 0; i < normalized.length; i += 1) {
      if (aliases.has(normalized[i])) matches.push(i);
    }
    if (matches.length > 1) {
      throw Object.assign(
        new Error(`Duplicate columns match ${role}.`),
        { code: 'CSV_DUPLICATE_COLUMN', role },
      );
    }
    mapped[role] = matches.length === 1 ? matches[0] : -1;
  }
  return mapped;
}

/**
 * Parse a long-form item CSV (UTF-8, RFC-4180).
 * Projects ML fields strictly separate from audit-only columns.
 */
export function parseItemCsv(bytesOrText, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxItems = options.maxItems ?? DEFAULT_MAX_ITEMS;
  const singleBasket = Boolean(options.singleBasket);
  const resolveConflicts = options.resolveConflicts ?? null; // null | 'keep_first' | 'split_independent'
  const fileName = cleanField(options.fileName) || 'items.csv';
  const mode = options.mode === 'audit' ? 'audit' : 'review';

  let text;
  let rows;
  try {
    text = decodeStrictUtf8(bytesOrText, maxBytes);
    rows = parseCsvRows(text, maxItems + 1);
  } catch (error) {
    return {
      ok: false,
      error: {
        code: error.code || 'CSV_PARSE_ERROR',
        messageKey: error.message,
        ...(error.code === 'TOO_MANY_ITEMS' ? { detail: `${maxItems}` } : {}),
      },
    };
  }

  if (rows.length < 2) {
    return {
      ok: false,
      error: { code: 'CSV_EMPTY', messageKey: 'The file needs a header row and at least one data row.' },
    };
  }

  const header = rows.shift();
  let cols;
  try {
    cols = mapCsvColumns(header);
  } catch (error) {
    return {
      ok: false,
      error: { code: error.code || 'CSV_HEADER_ERROR', messageKey: error.message },
    };
  }

  if (mode === 'review' && cols.description < 0) {
    return {
      ok: false,
      error: {
        code: 'CSV_MISSING_DESCRIPTION',
        messageKey: 'Include one column named description, descripcion, descripción, or item.',
      },
    };
  }
  if (mode === 'audit' && cols.classificationId < 0 && cols.archiveCode < 0 && cols.archiveDetail < 0) {
    return {
      ok: false,
      error: {
        code: 'CSV_MISSING_AUDIT_COLUMNS',
        messageKey: 'Include coded audit columns (archive_code or archive_detail, and classification_id).',
      },
    };
  }
  if (rows.length > maxItems) {
    return {
      ok: false,
      error: {
        code: 'TOO_MANY_ITEMS',
        messageKey: 'The file exceeds the maximum supported number of line items.',
        detail: `${maxItems}`,
      },
    };
  }
  if (rows.some(r => r.length !== header.length)) {
    return {
      ok: false,
      error: {
        code: 'CSV_COLUMN_MISMATCH',
        messageKey: 'Every row must have the same number of columns as the header.',
      },
    };
  }

  const cell = (row, idx) => (idx >= 0 ? row[idx].trim() : '');
  const cellRaw = (row, idx) => (idx >= 0 ? row[idx] : '');
  const hasAuditCols = cols.archiveCode >= 0 || cols.archiveDetail >= 0
    || cols.classificationId >= 0 || cols.classificationScheme >= 0
    || cols.quantity >= 0 || cols.unitValue >= 0 || cols.currency >= 0;

  const hasTenderIdCol = cols.tenderId >= 0;
  const warnings = [];

  // First pass: assign tentative basket keys and detect metadata conflicts within grouped baskets.
  const parsedRows = rows.map((row, idx) => {
    const sourceOrdinal = idx + 2; // header = 1
    const rawTenderId = cell(row, cols.tenderId);
    let basketKey;
    let sourceLabel;
    if (resolveConflicts === 'split_independent') {
      basketKey = `csv:row:${sourceOrdinal}`;
      sourceLabel = rawTenderId ? `${rawTenderId} · #${sourceOrdinal}` : `${fileName} · #${sourceOrdinal}`;
    } else if (hasTenderIdCol && rawTenderId) {
      basketKey = `csv:group:${rawTenderId}`;
      sourceLabel = rawTenderId;
    } else if (singleBasket && !hasTenderIdCol) {
      basketKey = 'csv:basket:1';
      sourceLabel = fileName;
    } else {
      basketKey = `csv:row:${sourceOrdinal}`;
      sourceLabel = `${fileName} · #${sourceOrdinal}`;
    }

    const mlContext = normalizeMlContext({
      title: cell(row, cols.title),
      buyerId: cell(row, cols.buyerId),
      buyerName: cell(row, cols.buyerName),
      procId: cell(row, cols.procId),
      procName: cell(row, cols.procName),
    });

    const archiveCode = cell(row, cols.archiveCode);
    const archiveDetail = cell(row, cols.archiveDetail);
    const auditHeader = hasAuditCols
      ? {
          archiveCode,
          archiveDetail,
          releaseId: '',
          ocid: rawTenderId,
        }
      : null;

    const itemAudit = hasAuditCols
      ? {
          classificationId: cell(row, cols.classificationId),
          classificationScheme: cell(row, cols.classificationScheme),
          quantity: cell(row, cols.quantity),
          unitValue: cell(row, cols.unitValue),
          currency: cell(row, cols.currency),
        }
      : null;

    return {
      basketKey,
      sourceLabel,
      sourceOrdinal,
      sourceId: cellRaw(row, cols.itemId),
      description: cell(row, cols.description),
      mlContext,
      auditHeader,
      itemAudit,
    };
  });

  // Group into baskets preserving first-occurrence order and checking conflicts.
  // Party roles (buyerId/buyerName, procId/procName) and audit headers
  // (archiveCode/archiveDetail) are reconciled coherently so a conflicting row
  // never pairs its name/detail onto an earlier row's different ID/code.
  const basketMap = new Map();
  const conflicts = [];

  const mergeCoherentPair = (target, incoming, keyA, keyB, r) => {
    const curA = target[keyA];
    const curB = target[keyB];
    const nextA = incoming[keyA];
    const nextB = incoming[keyB];
    let hasPairConflict = false;
    if (curA && nextA && curA !== nextA) {
      hasPairConflict = true;
      conflicts.push({
        basketKey: r.basketKey,
        sourceLabel: r.sourceLabel,
        field: keyA,
        firstValue: curA,
        conflictingValue: nextA,
        sourceOrdinal: r.sourceOrdinal,
      });
    }
    if (curB && nextB && curB !== nextB) {
      hasPairConflict = true;
      conflicts.push({
        basketKey: r.basketKey,
        sourceLabel: r.sourceLabel,
        field: keyB,
        firstValue: curB,
        conflictingValue: nextB,
        sourceOrdinal: r.sourceOrdinal,
      });
    }
    if (!hasPairConflict) {
      // Only backfill missing half when the non-empty values are coherent (or first pair was completely blank).
      if (!curA && nextA && (!curB || !nextB || curB === nextB)) {
        target[keyA] = nextA;
      }
      if (!curB && nextB && (!curA || !nextA || curA === nextA)) {
        target[keyB] = nextB;
      }
    }
  };

  for (const r of parsedRows) {
    let entry = basketMap.get(r.basketKey);
    if (!entry) {
      entry = {
        basketKey: r.basketKey,
        sourceKind: 'csv',
        sourceLabel: r.sourceLabel,
        sourceOrdinal: basketMap.size + 1,
        mlContext: { ...r.mlContext },
        auditHeader: r.auditHeader ? { ...r.auditHeader } : null,
        itemCount: 0,
      };
      basketMap.set(r.basketKey, entry);
    } else {
      const curTitle = entry.mlContext.title;
      const nextTitle = r.mlContext.title;
      if (!curTitle && nextTitle) {
        entry.mlContext.title = nextTitle;
      } else if (curTitle && nextTitle && curTitle !== nextTitle) {
        conflicts.push({
          basketKey: r.basketKey,
          sourceLabel: r.sourceLabel,
          field: 'title',
          firstValue: curTitle,
          conflictingValue: nextTitle,
          sourceOrdinal: r.sourceOrdinal,
        });
      }
      mergeCoherentPair(entry.mlContext, r.mlContext, 'buyerId', 'buyerName', r);
      mergeCoherentPair(entry.mlContext, r.mlContext, 'procId', 'procName', r);
      if (entry.auditHeader && r.auditHeader) {
        mergeCoherentPair(entry.auditHeader, r.auditHeader, 'archiveCode', 'archiveDetail', r);
      }
    }
    entry.itemCount += 1;
  }

  if (conflicts.length > 0 && resolveConflicts === null) {
    return {
      ok: false,
      conflict: {
        kind: 'csv_conflict',
        conflicts: conflicts.slice(0, 20),
        totalConflicts: conflicts.length,
        choices: [
          {
            id: 'keep_first',
            labelKey: 'Keep first tender metadata per group',
            detail: `${conflicts.length}`,
          },
          {
            id: 'split_independent',
            labelKey: 'Review each CSV row independently',
            detail: `${parsedRows.length}`,
          },
        ],
      },
    };
  }

  if (conflicts.length > 0 && resolveConflicts === 'keep_first') {
    warnings.push(`Resolved ${conflicts.length} conflicting tender metadata cell(s) by keeping the first value per group.`);
  }

  const baskets = [...basketMap.values()];
  const items = parsedRows.map(r => ({
    rowKey: `${r.basketKey}#${r.sourceOrdinal}`,
    basketKey: r.basketKey,
    sourceOrdinal: r.sourceOrdinal,
    sourceId: r.sourceId,
    ml: { description: r.description },
    audit: r.itemAudit,
  }));

  return { ok: true, baskets, items, warnings };
}

function extractReleaseRecord(release, index, sourceKindTag) {
  if (!release || typeof release !== 'object' || Array.isArray(release)) return null;
  const tender = release.tender && typeof release.tender === 'object' ? release.tender : null;
  const buyer = release.buyer && typeof release.buyer === 'object' ? release.buyer : null;
  const proc = tender?.procuringEntity && typeof tender.procuringEntity === 'object' ? tender.procuringEntity : null;
  const rawItems = Array.isArray(tender?.items) ? tender.items : [];
  return {
    index,
    sourceKindTag,
    ocid: cleanField(release.ocid),
    ocidRaw: verbatimId(release.ocid),
    releaseId: verbatimId(release.id),
    date: cleanField(release.date),
    tag: Array.isArray(release.tag) ? release.tag.map(cleanField).filter(Boolean) : [],
    mlContext: normalizeMlContext({
      title: tender?.title,
      buyerId: buyer?.id,
      buyerName: buyer?.name,
      procId: proc?.id,
      procName: proc?.name,
    }),
    auditHeader: {
      archiveCode: cleanField(tender?.mainProcurementCategoryCode),
      archiveDetail: cleanField(tender?.mainProcurementCategoryDetails),
      releaseId: verbatimId(release.id),
      ocid: verbatimId(release.ocid),
    },
    rawItems,
  };
}

/**
 * Parse JSON while preserving exact lexical source text for numeric
 * `quantity`, `amount`, `id`, and `ocid` fields (using JSON.parse reviver
 * `context.source` when supported by the JS runtime).
 * - For `quantity`/`amount`, if `context.source` is unavailable, mark
 *   precision unavailable rather than silently rounding via `String(Number)`.
 * - For `id`/`ocid`, if `context.source` is unavailable and the number is not
 *   a safe JS integer, mark `unsafeNumericId` so large numeric IDs never collide.
 */
export function parseOcdsJsonDocument(text, jsonParse = JSON.parse) {
  return jsonParse(text, (key, value, context) => {
    if (typeof value !== 'number') return value;
    if (key === 'quantity' || key === 'amount') {
      if (typeof context?.source === 'string') {
        return { [RAW_JSON_LEXEME]: context.source.trim(), precisionUnavailable: false };
      }
      return { [RAW_JSON_LEXEME]: null, precisionUnavailable: true };
    }
    if (key === 'id' || key === 'ocid') {
      if (typeof context?.source === 'string') {
        return { [RAW_JSON_LEXEME]: context.source.trim(), unsafeNumericId: false };
      }
      if (Number.isSafeInteger(value)) {
        return { [RAW_JSON_LEXEME]: String(value), unsafeNumericId: false };
      }
      return { [RAW_JSON_LEXEME]: null, unsafeNumericId: true };
    }
    return value;
  });
}

function extractOcdsDecimalString(rawVal) {
  if (rawVal === null || rawVal === undefined) return '';
  if (typeof rawVal === 'string') return rawVal.trim();
  if (rawVal && typeof rawVal === 'object' && RAW_JSON_LEXEME in rawVal) {
    return rawVal.precisionUnavailable ? PRECISION_UNAVAILABLE_MARKER : rawVal[RAW_JSON_LEXEME];
  }
  if (typeof rawVal === 'number') {
    return PRECISION_UNAVAILABLE_MARKER;
  }
  return String(rawVal).trim();
}

/**
 * Parse a local OCDS JSON file:
 * - Single Release
 * - Release Package (`releases: [...]`)
 * - Record Package (`records: [{ compiledRelease, ... }]`)
 * Never silently merges multiple releases or deduplicates equal item descriptions.
 */
export function parseOcdsJson(bytesOrText, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxItems = options.maxItems ?? DEFAULT_MAX_ITEMS;
  const selectedReleaseIndex = options.selectedReleaseIndex ?? null; // null | number | 'all'
  const fileName = cleanField(options.fileName) || 'ocds.json';
  const jsonParse = options._jsonParse ?? JSON.parse;

  let text;
  let doc;
  try {
    text = decodeStrictUtf8(bytesOrText, maxBytes);
    doc = parseOcdsJsonDocument(text, jsonParse);
  } catch (error) {
    return {
      ok: false,
      error: {
        code: error.code || 'JSON_PARSE_ERROR',
        messageKey: error.code ? error.message : 'The file is not valid JSON.',
      },
    };
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return {
      ok: false,
      error: { code: 'OCDS_UNSUPPORTED_SHAPE', messageKey: 'Unsupported OCDS JSON structure.' },
    };
  }

  const candidates = [];
  const warnings = [];
  let shape = '';

  try {
    if (Array.isArray(doc.records)) {
      shape = 'record_package';
      for (let i = 0; i < doc.records.length; i += 1) {
        const rec = doc.records[i];
        if (rec?.compiledRelease && typeof rec.compiledRelease === 'object') {
          const extracted = extractReleaseRecord(rec.compiledRelease, i, 'compiledRelease');
          if (extracted) {
            if (!extracted.ocid && rec.ocid) {
              extracted.ocid = cleanField(rec.ocid);
              extracted.auditHeader.ocid = verbatimId(rec.ocid);
            }
            candidates.push(extracted);
          }
        } else if (Array.isArray(rec?.releases) && rec.releases.length > 0) {
          // Explicit compiledRelease is required for records; expose releases only if single record lacks compiledRelease
          if (doc.records.length === 1) {
            shape = 'record_releases_only';
            for (let j = 0; j < rec.releases.length; j += 1) {
              const extracted = extractReleaseRecord(rec.releases[j], j, 'recordRelease');
              if (extracted) {
                if (!extracted.ocid && rec.ocid) {
                  extracted.ocid = cleanField(rec.ocid);
                  extracted.auditHeader.ocid = verbatimId(rec.ocid);
                }
                candidates.push(extracted);
              }
            }
          } else {
            warnings.push(`Record #${i + 1} has no compiledRelease and was skipped.`);
          }
        }
      }
    } else if (Array.isArray(doc.releases)) {
      shape = 'release_package';
      for (let i = 0; i < doc.releases.length; i += 1) {
        const extracted = extractReleaseRecord(doc.releases[i], i, 'release');
        if (extracted) candidates.push(extracted);
      }
    } else if (doc.tender && typeof doc.tender === 'object') {
      shape = 'single_release';
      const extracted = extractReleaseRecord(doc, 0, 'release');
      if (extracted) candidates.push(extracted);
    } else {
      return {
        ok: false,
        error: {
          code: 'OCDS_UNSUPPORTED_SHAPE',
          messageKey: 'Expected an OCDS release, release package, or record package with compiledRelease.',
        },
      };
    }

    if (candidates.length === 0) {
      return {
        ok: false,
        error: {
          code: 'OCDS_NO_RELEASES',
          messageKey: 'No usable OCDS release or compiledRelease was found in the file.',
        },
      };
    }

    // Detect whether multiple candidates share an OCID (multi-version history -> never silently combine)
    const seenOcids = new Set();
    let hasDuplicateOcid = false;
    for (const c of candidates) {
      if (c.ocid) {
        if (seenOcids.has(c.ocid)) hasDuplicateOcid = true;
        seenOcids.add(c.ocid);
      }
    }

    // Require explicit selection whenever there are multiple candidates and no selection was provided
    if (candidates.length > 1 && selectedReleaseIndex === null) {
      const choices = candidates.map((c, idx) => ({
        index: idx,
        releaseId: c.releaseId,
        ocid: c.ocid,
        date: c.date,
        tag: c.tag.join(', '),
        title: c.mlContext.title,
        itemCount: c.rawItems.length,
        sourceKindTag: c.sourceKindTag,
      }));
      return {
        ok: false,
        selectionRequired: {
          kind: 'ocds_releases',
          shape,
          allowAll: !hasDuplicateOcid,
          hasDuplicateOcid,
          choices,
        },
      };
    }

    let chosen;
    if (selectedReleaseIndex === 'all') {
      if (hasDuplicateOcid) {
        return {
          ok: false,
          error: {
            code: 'OCDS_DUPLICATE_OCID_VERSIONS',
            messageKey: 'Multiple release versions share the same OCID; select one specific release.',
          },
        };
      }
      chosen = candidates;
    } else {
      const idx = selectedReleaseIndex === null ? 0 : Number(selectedReleaseIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= candidates.length) {
        return {
          ok: false,
          error: { code: 'OCDS_INVALID_SELECTION', messageKey: 'The selected OCDS release index is invalid.' },
        };
      }
      chosen = [candidates[idx]];
    }

    const baskets = [];
    const items = [];
    let totalItems = 0;

    for (let bIdx = 0; bIdx < chosen.length; bIdx += 1) {
      const rel = chosen[bIdx];
      const scopeId = cleanField(rel.releaseId) || rel.ocid || `${fileName}#${rel.index + 1}`;
      const basketKey = `ocds:${rel.index + 1}:${scopeId}`;
      const sourceLabel = rel.ocid || cleanField(rel.releaseId) || rel.mlContext.title || `${fileName} #${rel.index + 1}`;
      const basketItems = [];

      for (let iIdx = 0; iIdx < rel.rawItems.length; iIdx += 1) {
        totalItems += 1;
        if (totalItems > maxItems) {
          return {
            ok: false,
            error: {
              code: 'TOO_MANY_ITEMS',
              messageKey: 'The file exceeds the maximum supported number of line items.',
              detail: `${maxItems}`,
            },
          };
        }
        const raw = rel.rawItems[iIdx] && typeof rel.rawItems[iIdx] === 'object' ? rel.rawItems[iIdx] : {};
        const sourceOrdinal = iIdx + 1;
        const sourceId = verbatimId(raw.id);
        const cls = raw.classification && typeof raw.classification === 'object' ? raw.classification : {};
        const unitValObj = raw.unit && typeof raw.unit === 'object' && raw.unit.value && typeof raw.unit.value === 'object'
          ? raw.unit.value
          : {};
        const row = {
          rowKey: `${basketKey}#${sourceOrdinal}`,
          basketKey,
          sourceOrdinal,
          sourceId,
          ml: { description: cleanField(raw.description) },
          audit: {
            classificationId: cleanField(cls.id),
            classificationScheme: cleanField(cls.scheme),
            quantity: extractOcdsDecimalString(raw.quantity),
            unitValue: extractOcdsDecimalString(unitValObj.amount),
            currency: cleanField(unitValObj.currency),
          },
        };
        basketItems.push(row);
        items.push(row);
      }

      baskets.push({
        basketKey,
        sourceKind: 'ocds',
        sourceLabel,
        sourceOrdinal: rel.index + 1,
        mlContext: rel.mlContext,
        auditHeader: rel.auditHeader,
        itemCount: basketItems.length,
      });
    }

    return { ok: true, baskets, items, warnings };
  } catch (error) {
    return {
      ok: false,
      error: {
        code: error.code || 'OCDS_PARSE_ERROR',
        messageKey: error.message || 'Unsupported OCDS JSON structure.',
      },
    };
  }
}

/**
 * Spreadsheet-safe CSV cell escaping (matches existing compras-py formula protection).
 * Leading zeros in IDs remain intact as quoted string literals.
 */
export function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replaceAll('"', '""')}"`;
}

/**
 * Build CSV export for reviewed item lines preserving original row order,
 * source ordinals, leading-zero IDs, actual route/policy, human decisions, and notes.
 */
export function buildItemExportCsv(baskets, items, decisionsByRowKey, segmentLabels = {}) {
  const basketByKey = new Map(baskets.map(b => [b.basketKey, b]));
  const header = [
    'basket_key',
    'source_label',
    'source_row',
    'source_id',
    'description',
    'model_route',
    'context_status',
    'model_status',
    'alternative_codes',
    'decision',
    'segment_code',
    'segment_or_note',
    'model_version',
    'policy_id',
    'mixed_basket_alert',
    'audit_position',
    'error_reason',
  ];
  const rows = [header];

  for (const item of items) {
    const basket = basketByKey.get(item.basketKey);
    const dec = decisionsByRowKey?.get?.(item.rowKey) ?? decisionsByRowKey?.[item.rowKey] ?? null;
    const choice = dec?.decision || '';
    const note = dec?.note || '';
    const decisionState = !choice
      ? 'pending'
      : choice === 'other'
        ? 'none_manual_review'
        : 'segment_selected';
    const segCode = decisionState === 'segment_selected' ? choice : '';
    const segOrNote = decisionState === 'none_manual_review'
      ? note
      : segCode
        ? (segmentLabels[segCode] || segCode)
        : '';
    const altCodes = Array.isArray(item.alternatives)
      ? item.alternatives.map(a => a.code).join(' | ')
      : '';
    const alertVal = basket?.mixedAlert
      ? (basket.mixedAlert.eligible ? (basket.mixedAlert.alert ? 'alert' : 'none') : 'ineligible')
      : '';
    const auditPos = basket?.audit?.archivePosition ?? basket?.audit?.archive_position ?? '';

    rows.push([
      item.basketKey,
      basket?.sourceLabel ?? '',
      item.sourceOrdinal,
      item.sourceId ?? '',
      item.description ?? '',
      item.route ?? '',
      item.contextStatus ?? '',
      item.status ?? '',
      altCodes,
      decisionState,
      segCode,
      segOrNote,
      item.modelVersion ?? '',
      item.policyId ?? '',
      alertVal,
      auditPos,
      item.usable === false ? (item.reason || 'unusable_input') : '',
    ]);
  }
  return '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/**
 * Build CSV export for coded-file deterministic audit results (per basket).
 */
export function buildAuditExportCsv(baskets, auditNotesByBasketKey = null) {
  const header = [
    'basket_key',
    'source_label',
    'source_ordinal',
    'ocid',
    'release_id',
    'audit_status',
    'archive_code',
    'archive_regime',
    'archive_position',
    'item_count',
    'classified_item_count',
    'unknown_item_count',
    'distinct_segments',
    'count_winners',
    'mixed_status',
    'homogeneous_disagreement',
    'mixed_outside_comodes',
    'archive_absent',
    'quantity_missing',
    'value_eligible',
    'value_currency',
    'value_winners',
    'value_winners_change',
    'reviewer_note',
  ];
  const rows = [header];

  for (const basket of baskets) {
    const a = basket.audit || {};
    const f = a.flags || {};
    const v = a.value || {};
    const segCount = a.segmentCounts && typeof a.segmentCounts === 'object'
      ? Object.keys(a.segmentCounts).length
      : '';
    const note = auditNotesByBasketKey?.get?.(basket.basketKey) ?? auditNotesByBasketKey?.[basket.basketKey] ?? '';
    rows.push([
      basket.basketKey,
      basket.sourceLabel ?? '',
      basket.sourceOrdinal ?? '',
      basket.auditHeader?.ocid ?? '',
      basket.auditHeader?.releaseId ?? '',
      a.status ?? '',
      a.archiveCode ?? '',
      a.archiveRegime ?? '',
      a.archivePosition ?? '',
      a.itemCount ?? basket.itemCount ?? 0,
      a.classifiedItemCount ?? '',
      a.unknownItemCount ?? '',
      segCount,
      Array.isArray(a.countWinners) ? a.countWinners.join(' | ') : '',
      a.mixed ?? '',
      Boolean(f.homogeneousDisagreement),
      Boolean(f.mixedOutsideComodes),
      Boolean(f.archiveAbsent),
      Boolean(f.quantityMissing),
      Boolean(v.eligible ?? f.valueEligible),
      v.currency ?? '',
      Array.isArray(v.winners) ? v.winners.join(' | ') : '',
      v.winnerSetChanged === null || v.winnerSetChanged === undefined ? '' : Boolean(v.winnerSetChanged),
      note,
    ]);
  }
  return '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
