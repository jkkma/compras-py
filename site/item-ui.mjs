import { replaceContents } from './dom.mjs';
/**
 * Bilingual UI controller for the Line Items / OCDS (56-segment) reviewer tab
 * and the deterministic Coded OCDS Audit tab.
 *
 * Design invariants:
 * - Lazy initialization: zero worker or asset fetches happen until the user activates
 *   #tab-items or #tab-audit.
 * - Audit-only tab (#tab-audit) never loads ML models or known-parties assets.
 * - Human decisions are never pre-selected and are preserved across pagination,
 *   filters, language switches, and failed/cancelled subsequent imports.
 * - Never presents model scores as probabilities or automatically overrides headers.
 */
import {
  DEFAULT_MAX_FILE_BYTES,
  buildAuditExportCsv,
  buildItemExportCsv,
} from './import-parser.mjs';

const ITEM_EXAMPLES = {
  fuel: {
    title: 'Adquisición de combustibles y lubricantes para flota institucional',
    items: [
      'Gasoil común tipo III',
      'Nafta súper 95 octanos',
      'Aceite lubricante sintético 15W40 para motores diésel',
      'Aceite hidráulico ISO VG 68 en bidón de 20 litros',
    ].join('\n'),
  },
  mixed: {
    title: 'Adquisición de equipamiento informático, mobiliario y respaldo eléctrico',
    items: [
      'Computadora portátil notebook procesador i7 16GB RAM SSD 512GB',
      'Impresora láser multifunción monocromática de red',
      'Silla ergonómica giratoria con apoyabrazos regulables',
      'Escritorio de oficina de melamina con cajonera',
      'Generador eléctrico portátil a gasolina 5 kVA',
      'Cable eléctrico subterráneo 4x10 mm2',
    ].join('\n'),
  },
};

const SAMPLE_CODED_OCDS = JSON.stringify({
  ocid: 'ocds-sample-py-2026-001',
  id: 'ocds-sample-py-2026-001-tender',
  date: '2026-06-15T12:00:00Z',
  tag: ['tender'],
  buyer: {
    id: 'DNCP-SICP-CODE-21',
    name: 'Entidad de ejemplo',
  },
  tender: {
    id: '499999',
    title: 'Adquisición de equipos informáticos y mobiliario (ejemplo sintético)',
    mainProcurementCategoryDetails: 'Bienes - Muebles y mobiliario',
    procuringEntity: {
      id: 'DNCP-SICP-CODE-21',
      name: 'Entidad de ejemplo',
    },
    items: [
      {
        id: '001',
        description: 'Computadora portátil notebook 16GB RAM',
        classification: { scheme: 'catalogoNivel5DNCP', id: '43211503-001' },
        quantity: 10,
        unit: { value: { amount: 6500000, currency: 'PYG' } },
      },
      {
        id: '002',
        description: 'Monitor LED 24 pulgadas Full HD',
        classification: { scheme: 'catalogoNivel5DNCP', id: '43211902-001' },
        quantity: 10,
        unit: { value: { amount: 1450000, currency: 'PYG' } },
      },
      {
        id: '003',
        description: 'Switch de red administrable 24 puertos',
        classification: { scheme: 'catalogoNivel5DNCP', id: '43222612-001' },
        unit: { value: { amount: 2800000, currency: 'PYG' } },
      },
      {
        id: '004',
        description: 'Silla ergonómica giratoria para oficina',
        classification: { scheme: 'catalogoNivel5DNCP', id: '56112104-001' },
        quantity: 6,
        unit: { value: { amount: 950000, currency: 'PYG' } },
      },
    ],
  },
}, null, 2);

const ARCHIVE_POSITION_LABELS = {
  strict_majority: 'Matches more than half the items',
  unique_plurality_no_majority: 'Matches the most frequent category',
  tied_plurality: 'Matches one of the tied most frequent categories',
  minority: 'Matches some items',
  archive_segment_absent: 'Does not appear among the item codes',
  legacy_code_outside_modern_comparison: 'The tender category belongs to an older catalog',
  unmapped_or_missing_archive_code: 'The tender category is missing or unrecognized',
  incomplete_item_classifications_or_no_items: 'The file has no items or some item codes are missing or unrecognized',
};

const COMPARABLE_ARCHIVE_POSITIONS = new Set([
  'strict_majority',
  'unique_plurality_no_majority',
  'tied_plurality',
  'minority',
  'archive_segment_absent',
]);

function hasComparableCategories(audit) {
  return audit?.status === 'available' && COMPARABLE_ARCHIVE_POSITIONS.has(audit.archivePosition);
}

const INELIGIBLE_REASON_LABELS = {
  no_items: 'no items',
  classification_incomplete: 'some item codes are missing or unrecognized',
  quantity_missing: 'some items are missing quantities',
  quantity_invalid: 'some quantities could not be read exactly',
  unit_value_missing: 'some items are missing unit prices',
  unit_value_invalid: 'some unit prices could not be read exactly',
  unit_currency_missing: 'some prices are missing the currency',
  mixed_unit_currencies: 'prices use different currencies',
};

const CONFLICT_FIELD_LABELS = {
  title: 'Title',
  buyerId: 'Buyer ID',
  buyerName: 'Buyer name',
  procId: 'Contracting unit ID',
  procName: 'Contracting unit name',
  archiveCode: 'Tender category code',
  archiveDetail: 'Tender category name',
};

// Result strings live here with their bilingual renderer, so title-only visitors
// do not download the item/audit copy until they open either workflow.
const ES_RESULT_COPY = {
  'Paste or upload items to see possible categories.': 'Pegá o cargá ítems para ver posibles categorías.',
  'Review the flagged cases against the tender documents.': 'Compará los casos marcados con el pliego.',
  'Pasted items': 'Ítems pegados',
  'Title': 'Título',
  'Buyer ID': 'Código del comprador',
  'Buyer name': 'Nombre del comprador',
  'Contracting unit ID': 'Código de la entidad convocante',
  'Contracting unit name': 'Nombre de la entidad convocante',
  'Tender category code': 'Código de la categoría del llamado',
  'Tender category name': 'Nombre de la categoría del llamado',
  'Used item descriptions and tender details': 'Se usaron las descripciones y los datos del llamado',
  'Used item descriptions': 'Se usaron las descripciones de los ítems',
  'Some tender details are missing. This review uses the item descriptions.': 'Faltan algunos datos del llamado. La revisión usa las descripciones de los ítems.',
  'Items may span several categories': 'Los ítems podrían corresponder a varias categorías',
  'Compare the individual items before choosing a category for the whole tender.': 'Revisá los ítems uno por uno antes de elegir la categoría del llamado.',
  'Categories behind this alert': 'Categorías que explican la alerta',
  'Categories behind this alert, based on the descriptions': 'Categorías que explican la alerta según las descripciones',
  'With 2–5 items this alert can miss mixed groups. Review the items one by one.': 'Con 2 a 5 ítems, la alerta puede pasar por alto grupos con varias categorías. Revisá los ítems uno por uno.',
  'Review small groups item by item, even when there is no alert.': 'Revisá los grupos pequeños ítem por ítem, aun cuando no aparezca una alerta.',
  'Add a tender title and at least two usable item descriptions to check for mixed categories.': 'Agregá un título y al menos dos descripciones de ítems para detectar si podrían corresponder a varias categorías.',
  'Item row': 'Fila de origen',
  'Review this item': 'Revisá este ítem',
  'No category suggestions': 'Sin sugerencias de categoría',
  'DNCP code': 'Código DNCP',
  'Tenders in the file': 'Convocatorias del archivo',
  'There are no tenders in the file.': 'El archivo no contiene convocatorias.',
  'Several item categories': 'Ítems de varias categorías',
  'All items in another category': 'Todos los ítems corresponden a otra categoría',
  'Tender category outside the most frequent item categories': 'Categoría del llamado fuera de las más frecuentes',
  'Tender category absent from the items': 'Categoría del llamado ausente en los ítems',
  'Tenders with missing item quantities': 'Convocatorias con cantidades faltantes',
  'Top categories by amount and item count differ': 'Distintas categorías principales por monto y por cantidad de ítems',
  'There is not enough information to compare the tender category and the item codes.': 'Faltan datos para comparar la categoría del llamado con los códigos de los ítems.',
  'Category in the file': 'Categoría del llamado en el archivo',
  'Comparison with items': 'Comparación con los ítems',
  'Most frequent item categories': 'Categorías más frecuentes de los ítems',
  'Item categories': 'Categorías de los ítems',
  'Check by amount': 'Control por monto',
  'Cannot calculate': 'No se puede calcular',
  'different from the most frequent item categories': 'difiere de las categorías más frecuentes de los ítems',
  'matches the most frequent item categories': 'coincide con las categorías más frecuentes de los ítems',
  'The tender category is not among the most frequent categories of the coded items. Review the details.': 'La categoría del llamado no está entre las más frecuentes de los ítems codificados. Revisá el detalle.',
  'Items have more than one category': 'Los ítems corresponden a varias categorías',
  'Some item codes are missing or unrecognized': 'Faltan códigos de ítems o hay códigos que no se reconocen',
  'Some items are missing quantities': 'Faltan cantidades en algunos ítems',
  'Check by amount differs when only positive quantities are used': 'El control por monto cambia al usar solo cantidades positivas',
  'No differences flagged': 'Sin diferencias marcadas',
  'Matches more than half the items': 'Coincide con más de la mitad de los ítems',
  'Matches the most frequent category': 'Coincide con la categoría más frecuente',
  'Matches one of the tied most frequent categories': 'Coincide con una de las categorías empatadas como más frecuentes',
  'Matches some items': 'Coincide con algunos ítems',
  'Does not appear among the item codes': 'No aparece entre los códigos de los ítems',
  'The tender category belongs to an older catalog': 'La categoría del llamado pertenece a un catálogo anterior',
  'The tender category is missing or unrecognized': 'Falta la categoría del llamado o el código no se reconoce',
  'The file has no items or some item codes are missing or unrecognized': 'El archivo no tiene ítems o faltan códigos de ítems que se puedan reconocer',
  'no items': 'no hay ítems',
  'some item codes are missing or unrecognized': 'faltan códigos de ítems o hay códigos que no se reconocen',
  'some items are missing quantities': 'faltan cantidades en algunos ítems',
  'some quantities could not be read exactly': 'no se pudo leer con precisión alguna cantidad',
  'some items are missing unit prices': 'faltan algunos precios unitarios',
  'some unit prices could not be read exactly': 'no se pudo leer con precisión algún precio unitario',
  'some prices are missing the currency': 'falta la moneda de algunos precios',
  'prices use different currencies': 'los precios están en distintas monedas',
};

function makeCell(label, t) {
  const cell = document.createElement('td');
  cell.setAttribute('role', 'cell');
  const caption = document.createElement('span');
  caption.className = 'mobile-cell-label';
  caption.setAttribute('aria-hidden', 'true');
  caption.textContent = t(label);
  cell.append(caption);
  return cell;
}

function makePill(text, variant = '') {
  const pill = document.createElement('span');
  pill.className = `meta-pill${variant ? ` ${variant}` : ''}`;
  pill.textContent = text;
  return pill;
}

function triggerCsvDownload(csvText, filename) {
  const url = URL.createObjectURL(new Blob([csvText], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function normalizePagePayload(msg) {
  if (msg.page && typeof msg.page === 'object') {
    return msg.page;
  }
  return {
    page: Number(msg.page) || 1,
    pageSize: Number(msg.pageSize) || 50,
    total: Number(msg.total) || 0,
    totalPages: Number(msg.totalPages) || 1,
    items: Array.isArray(msg.items) ? msg.items : [],
  };
}

function normalizeKnownPartiesPayload(data) {
  const toEntries = (list) => {
    if (!Array.isArray(list)) return [];
    return list
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return null;
        const id = String(entry.id ?? entry.party_id ?? '').trim();
        const name = String(entry.name ?? entry.party_name ?? '').trim();
        if (!id && !name) return null;
        return { id, name, count: Number(entry.count ?? 0) };
      })
      .filter(Boolean);
  };
  const buyers = toEntries(data?.buyers ?? data?.buyer ?? data?.parties);
  const procs = toEntries(
    data?.procuringEntities
    ?? data?.procuring_entities
    ?? data?.procs
    ?? data?.uocs
    ?? data?.parties,
  );
  return { buyers, procs };
}

export function createItemUi({ getLanguage, t: translate }) {
  const $ = (selector) => document.querySelector(selector);
  const t = (key) => getLanguage() === 'es' ? (ES_RESULT_COPY[key] ?? translate(key)) : key;

  let initialized = false;
  let itemsWorker = null;
  let auditWorker = null;
  let manifest = null;
  let manifestPromise = null;
  let partiesLoaded = false;
  let partiesPromise = null;
  const buyerLookup = new Map();
  const procLookup = new Map();

  let requestSeq = 0;
  const nextRequestId = (prefix) => `${prefix}-${++requestSeq}`;

  // Per-panel state kept completely separate so audit runs never disturb item decisions
  const itemsState = {
    intentSeq: 0,
    activeRunId: null,
    activePageReqId: null,
    activeExportReqId: null,
    pendingFilePayload: null, // { file, fileKind, fileName, singleBasket, runMixedAlert }
    pendingRunMeta: null, // { kind: 'paste'|'file', input, preserveDecisions }
    lastCompletedInput: null, // { kind: 'paste'|'file', input } for recovery after worker crash
    workerLostJob: false,
    selectionPrompt: null,
    jobId: null,
    manifestVersion: '',
    summary: null,
    baskets: [],
    warnings: [],
    currentPage: { page: 1, pageSize: 50, total: 0, totalPages: 1, items: [] },
    filter: { basketKey: null, status: '', segment: '', mixedSegment: '', search: '' },
    decisions: new Map(), // rowKey -> { decision: string, note: string }
    noticeFn: () => t('Paste or upload items to see possible categories.'),
    noticeError: false,
    progressState: null, // { stage, done, total } | null
    searchTimer: null,
  };

  const auditState = {
    intentSeq: 0,
    activeRunId: null,
    pendingFilePayload: null, // { file, rawText, fileKind, fileName, singleBasket }
    selectionPrompt: null,
    jobId: null,
    summary: null,
    baskets: [],
    warnings: [],
    page: 1,
    pageSize: 50,
    notes: new Map(), // basketKey -> string
    noticeFn: () => t('Review the flagged cases against the tender documents.'),
    noticeError: false,
  };

  const requestOrigins = new Map(); // requestId -> { panel: 'items'|'audit', kind: 'run'|'page'|'export' }

  const fmtNum = (n) => new Intl.NumberFormat(getLanguage() === 'es' ? 'es-PY' : 'en-US').format(n);

  function warningSuffix(warnings) {
    const warning = warnings[0];
    if (!warning) return '';
    const spanish = getLanguage() === 'es';
    if (warning.kind === 'blank_lines') {
      return spanish
        ? ` Se omitieron las líneas vacías (${fmtNum(warning.count)}). Se conservó la numeración original.`
        : ` Skipped blank lines (${fmtNum(warning.count)}) and kept the original line numbers.`;
    }
    if (warning.kind === 'conflicting_values') {
      return spanish
        ? ` Se conservó el primer dato de cada llamado al encontrar valores distintos (${fmtNum(warning.count)}).`
        : ` Kept the first value for each tender where values differed (${fmtNum(warning.count)}).`;
    }
    if (warning.kind === 'record_without_compiled_release') {
      return spanish
        ? ` Se omitió el registro ${fmtNum(warning.recordNumber)} porque le falta la versión consolidada (compiledRelease).`
        : ` Skipped record ${fmtNum(warning.recordNumber)} because it has no compiled summary (compiledRelease).`;
    }
    return '';
  }

  function segmentName(code) {
    if (!code) return '';
    const entry = manifest?.segments?.[code];
    if (!entry) return '';
    return getLanguage() === 'es' ? (entry.es ?? entry.en ?? '') : (entry.en ?? entry.es ?? '');
  }

  function segmentDisplay(code, fallbackLabel = '') {
    const label = segmentName(code) || fallbackLabel;
    return label && label !== code ? `${label} · ${code}` : String(code);
  }

  function segmentLabelMap() {
    const out = {};
    if (manifest?.segments) {
      const lang = getLanguage();
      for (const [code, names] of Object.entries(manifest.segments)) {
        out[code] = lang === 'es' ? (names.es ?? names.en ?? code) : (names.en ?? names.es ?? code);
      }
    }
    return out;
  }

  function clearRequestsForPanel(panel) {
    for (const [reqId, meta] of requestOrigins.entries()) {
      if (meta.panel === panel) requestOrigins.delete(reqId);
    }
  }

  function resetWorker(panel) {
    if (panel === 'audit') {
      if (auditWorker) {
        try { auditWorker.terminate(); } catch { /* ignore */ }
        auditWorker = null;
      }
      clearRequestsForPanel('audit');
      auditState.activeRunId = null;
      setAuditBusy(false);
    } else {
      if (itemsWorker) {
        try { itemsWorker.terminate(); } catch { /* ignore */ }
        itemsWorker = null;
      }
      clearRequestsForPanel('items');
      itemsState.activeRunId = null;
      itemsState.activePageReqId = null;
      itemsState.activeExportReqId = null;
      itemsState.pendingRunMeta = null;
      setItemsProgress(null);
      setItemsBusy(false);
    }
  }

  function renderWorkerRecoveryPrompt(detail = '') {
    itemsState.workerLostJob = true;
    itemsState.selectionPrompt = {
      kind: 'worker_recovery',
      detail,
      canReload: Boolean(itemsState.lastCompletedInput),
    };
    renderSelectionBox('items');
  }

  function ensureWorker(panel) {
    if (panel === 'audit') {
      if (auditWorker) return auditWorker;
      auditWorker = new Worker(new URL('./review-worker.mjs', import.meta.url), { type: 'module' });
      auditWorker.addEventListener('message', handleWorkerMessage);
      auditWorker.addEventListener('error', (event) => {
        const detail = event?.message || '';
        resetWorker('audit');
        setAuditMessage(
          () => formatPreservedError('The local worker encountered an error.', detail, Boolean(auditState.jobId)),
          true,
        );
      });
      return auditWorker;
    }
    if (itemsWorker) return itemsWorker;
    itemsWorker = new Worker(new URL('./review-worker.mjs', import.meta.url), { type: 'module' });
    itemsWorker.addEventListener('message', handleWorkerMessage);
    itemsWorker.addEventListener('error', (event) => {
      const detail = event?.message || '';
      const hadJob = Boolean(itemsState.jobId);
      resetWorker('items');
      setItemsMessage(
        () => formatPreservedError('The local worker encountered an error.', detail, hadJob),
        true,
      );
      if (hadJob) {
        renderWorkerRecoveryPrompt(detail);
      }
    });
    return itemsWorker;
  }

  async function ensureItemsMetadata() {
    const assetsBase = new URL('./assets/', import.meta.url);
    const manifestUrl = new URL('item-manifest.json', assetsBase);

    if (!manifest && !manifestPromise) {
      manifestPromise = fetch(manifestUrl)
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((data) => {
          if (!data || typeof data !== 'object' || !Array.isArray(data.classes)) {
            throw new Error('Invalid item manifest.');
          }
          manifest = data;
          populateSegmentFilter();
          if (itemsState.jobId) {
            renderBasketsSummary();
            renderItemsTable();
          }
          return data;
        })
        .catch(() => {
          manifestPromise = null;
          return null;
        });
    }
    const loadedManifest = manifest ?? (await manifestPromise);

    if (loadedManifest && !partiesLoaded && !partiesPromise) {
      partiesPromise = import('./item-inference.mjs')
        .then(({ fetchVerifiedAsset }) => fetchVerifiedAsset(loadedManifest, 'parties', { baseURL: assetsBase }))
        .then((bytes) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
        .then((data) => {
          partiesLoaded = true;
          if (data) populatePartyDatalists(data);
        })
        .catch(() => {
          partiesPromise = null;
        });
    }
    return loadedManifest;
  }

  function populatePartyDatalists(data) {
    const { buyers, procs } = normalizeKnownPartiesPayload(data);
    const buyerList = $('#known-buyers-list');
    const procList = $('#known-procs-list');
    buyerLookup.clear();
    procLookup.clear();

    const fill = (listEl, entries, map) => {
      if (!listEl) return;
      const frag = document.createDocumentFragment();
      for (const p of entries) {
        const display = p.name && p.id ? `${p.name} (${p.id})` : (p.name || p.id);
        map.set(display, p);
        const opt = document.createElement('option');
        opt.value = display;
        frag.append(opt);
      }
      replaceContents(listEl, frag);
    };
    fill(buyerList, buyers, buyerLookup);
    fill(procList, procs, procLookup);
  }

  function populateSegmentFilter() {
    const select = $('#items-filter-segment');
    if (!select) return;
    const prev = select.value;
    const frag = document.createDocumentFragment();
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = t('All segments');
    frag.append(allOpt);

    const codes = Array.isArray(manifest?.classes)
      ? manifest.classes
      : Object.keys(manifest?.segments ?? {}).sort();

    for (const code of codes) {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = segmentDisplay(code);
      frag.append(opt);
    }
    replaceContents(select, frag);
    if (prev && [...select.options].some((o) => o.value === prev)) {
      select.value = prev;
    }
  }

  const ERROR_CODE_FALLBACKS = {
    FILE_SIZE: 'The file exceeds the maximum supported size.',
    ITEM_LIMIT: 'The file exceeds the maximum supported number of line items.',
    INVALID_FILE_KIND: 'Expected a CSV or OCDS JSON file.',
    INVALID_MODE: 'Unsupported review mode.',
    UNKNOWN_JOB: 'The previous background review is no longer available.',
    ITEM_GZIP_UNSUPPORTED: 'Open the reviewer in a browser that supports gzip decompression.',
    REVIEW_FAILED: 'Could not review the input.',
  };

  function formatPreservedError(messageKey, detail, hasPrevious) {
    const resolvedKey = ERROR_CODE_FALLBACKS[messageKey] || messageKey;
    const parts = [t(resolvedKey)];
    if (detail && detail !== resolvedKey && detail !== messageKey) {
      if (getLanguage() === 'en' || /^\d+$/.test(detail) || t(detail) !== detail) parts.push(`(${t(detail)})`);
    }
    if (hasPrevious) parts.push(t('The previous review has been preserved.'));
    return parts.join(' ');
  }

  function setItemsMessage(fnOrKey, isError = false) {
    itemsState.noticeFn = typeof fnOrKey === 'function' ? fnOrKey : () => t(fnOrKey);
    itemsState.noticeError = isError;
    const box = $('#items-message');
    if (box) {
      box.textContent = itemsState.noticeFn();
      box.classList.toggle('error', itemsState.noticeError);
    }
  }

  function setAuditMessage(fnOrKey, isError = false) {
    auditState.noticeFn = typeof fnOrKey === 'function' ? fnOrKey : () => t(fnOrKey);
    auditState.noticeError = isError;
    const box = $('#audit-message');
    if (box) {
      box.textContent = auditState.noticeFn();
      box.classList.toggle('error', auditState.noticeError);
    }
  }

  function setItemsBusy(busy) {
    const cancelBtn = $('#items-cancel');
    const analyzeBtn = $('#items-analyze');
    if (cancelBtn) cancelBtn.hidden = !busy;
    if (analyzeBtn) analyzeBtn.disabled = busy;
  }

  function setAuditBusy(busy) {
    const cancelBtn = $('#audit-cancel');
    const sampleBtn = $('#audit-sample-btn');
    if (cancelBtn) cancelBtn.hidden = !busy;
    if (sampleBtn) sampleBtn.disabled = busy;
  }

  function stageLabel(stage) {
    if (stage === 'parsing') return t('Parsing input…');
    if (stage === 'loading_models') return t('Loading item models…');
    if (stage === 'scoring') return t('Scoring line items…');
    if (stage === 'auditing') return t('Running coded-file audit…');
    return t('Processing…');
  }

  function setItemsProgress(progress) {
    itemsState.progressState = progress;
    const wrap = $('#items-progress-wrap');
    const bar = $('#items-progress-bar');
    const text = $('#items-progress-text');
    if (!wrap || !bar || !text) return;
    if (!progress) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    const total = Number(progress.total) || 0;
    const done = Number(progress.done) || 0;
    if (total > 0) {
      bar.max = total;
      bar.value = Math.min(done, total);
      text.textContent = `${stageLabel(progress.stage)} ${fmtNum(done)} / ${fmtNum(total)}`;
    } else {
      bar.removeAttribute('value');
      text.textContent = stageLabel(progress.stage);
    }
  }

  let savedManualProc = null;

  function syncSameProcFields() {
    const checked = $('#items-same-proc')?.checked ?? false;
    const buyerId = $('#items-buyer-id');
    const buyerName = $('#items-buyer-name');
    const procSearch = $('#items-proc-search');
    const procId = $('#items-proc-id');
    const procName = $('#items-proc-name');
    if (!procId || !procName) return;
    if (checked) {
      if (savedManualProc === null) {
        savedManualProc = {
          search: procSearch?.value ?? '',
          id: procId.value,
          name: procName.value,
        };
      }
      procId.value = buyerId?.value ?? '';
      procName.value = buyerName?.value ?? '';
    } else if (savedManualProc !== null) {
      if (procSearch) procSearch.value = savedManualProc.search;
      procId.value = savedManualProc.id;
      procName.value = savedManualProc.name;
      savedManualProc = null;
    }
    if (procSearch) procSearch.disabled = checked;
    procId.disabled = checked;
    procName.disabled = checked;
  }

  function readMlContextForm() {
    const sameProc = $('#items-same-proc')?.checked ?? false;
    const buyerId = $('#items-buyer-id')?.value?.trim() ?? '';
    const buyerName = $('#items-buyer-name')?.value?.trim() ?? '';
    return {
      title: $('#items-context-title')?.value?.trim() ?? '',
      buyerId,
      buyerName,
      procId: sameProc ? buyerId : ($('#items-proc-id')?.value?.trim() ?? ''),
      procName: sameProc ? buyerName : ($('#items-proc-name')?.value?.trim() ?? ''),
    };
  }

  function clearSelectionBox(panel) {
    const state = panel === 'audit' ? auditState : itemsState;
    state.selectionPrompt = null;
    const box = $(panel === 'audit' ? '#audit-selection-box' : '#items-selection-box');
    if (box) {
      box.hidden = true;
      replaceContents(box);
    }
  }

  function renderSelectionBox(panel) {
    const state = panel === 'audit' ? auditState : itemsState;
    const box = $(panel === 'audit' ? '#audit-selection-box' : '#items-selection-box');
    if (!box) return;
    const prompt = state.selectionPrompt;
    if (!prompt) {
      box.hidden = true;
      replaceContents(box);
      return;
    }
    box.hidden = false;
    replaceContents(box);

    const kind = prompt.kind;
    const choices = Array.isArray(prompt.choices) ? prompt.choices : [];
    const heading = document.createElement('h4');
    const desc = document.createElement('p');
    const list = document.createElement('div');
    list.className = 'selection-choices';

    if (kind === 'ocds_releases') {
      const seenOcids = new Set();
      let hasDupOcid = Boolean(prompt.hasDuplicateOcid);
      for (const c of choices) {
        if (c?.ocid) {
          if (seenOcids.has(c.ocid)) hasDupOcid = true;
          seenOcids.add(c.ocid);
        }
      }
      const allowAll = prompt.allowAll !== undefined ? Boolean(prompt.allowAll) : !hasDupOcid;

      heading.textContent = t('Choose which OCDS release to load');
      desc.textContent = hasDupOcid
        ? t('This file contains multiple release versions sharing the same OCID. Select one specific release; versions are never merged silently.')
        : t('This file contains multiple OCDS releases. Select one release or load each distinct release as a separate basket.');

      if (allowAll && choices.length > 1) {
        const allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = 'selection-choice-btn';
        allBtn.dataset.selectionValue = 'all';
        const titleLine = document.createElement('span');
        titleLine.textContent = getLanguage() === 'es'
          ? `Cargar las ${fmtNum(choices.length)} convocatorias por separado`
          : `Load all ${fmtNum(choices.length)} releases as separate baskets`;
        allBtn.append(titleLine);
        allBtn.addEventListener('click', () => resolveSelection(panel, { selectedReleaseIndex: 'all' }));
        list.append(allBtn);
      }

      choices.forEach((choice, idx) => {
        const indexVal = choice.index ?? idx;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'selection-choice-btn';
        btn.dataset.selectionValue = String(indexVal);

        const primary = document.createElement('span');
        const label = choice.title || choice.ocid || choice.releaseId || `#${indexVal + 1}`;
        primary.textContent = `${indexVal + 1}. ${label}`;
        if (choice.title) primary.lang = 'es';

        const metaParts = [];
        if (choice.ocid) metaParts.push(choice.ocid);
        if (choice.releaseId && choice.releaseId !== choice.ocid) metaParts.push(`ID ${choice.releaseId}`);
        if (choice.date) metaParts.push(choice.date.slice(0, 10));
        if (choice.tag) metaParts.push(choice.tag);
        if (choice.itemCount !== undefined) {
          metaParts.push(getLanguage() === 'es'
            ? `${fmtNum(choice.itemCount)} ítems`
            : `${fmtNum(choice.itemCount)} items`);
        }
        const meta = document.createElement('span');
        meta.className = 'selection-choice-meta';
        meta.textContent = metaParts.join(' · ');

        btn.append(primary, meta);
        btn.addEventListener('click', () => resolveSelection(panel, { selectedReleaseIndex: indexVal }));
        list.append(btn);
      });
    } else if (kind === 'csv_conflict') {
      heading.textContent = t('Conflicting tender metadata in CSV');
      desc.textContent = t('Rows sharing the same tender ID have different metadata values. Choose how to proceed before running the review.');

      if (Array.isArray(prompt.conflicts) && prompt.conflicts.length > 0) {
        const ul = document.createElement('ul');
        ul.className = 'selection-conflict-list';
        prompt.conflicts.slice(0, 5).forEach((c) => {
          const li = document.createElement('li');
          const field = t(CONFLICT_FIELD_LABELS[c.field] ?? c.field);
          const row = fmtNum(c.sourceOrdinal);
          li.textContent = getLanguage() === 'es'
            ? `${c.sourceLabel || c.basketKey} · ${field} (fila ${row}) · «${c.firstValue}» y «${c.conflictingValue}»`
            : `${c.sourceLabel || c.basketKey} · ${field} (row ${row}) · “${c.firstValue}” and “${c.conflictingValue}”`;
          ul.append(li);
        });
        box.append(heading, desc, ul);
      } else {
        box.append(heading, desc);
      }

      const conflictChoices = choices.length > 0
        ? choices
        : [
            { id: 'keep_first', labelKey: 'Keep first tender metadata per group' },
            { id: 'split_independent', labelKey: 'Review each CSV row independently' },
          ];
      for (const choice of conflictChoices) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'selection-choice-btn';
        btn.dataset.selectionValue = choice.id;
        btn.textContent = t(choice.labelKey || choice.id);
        btn.addEventListener('click', () => resolveSelection(panel, { resolveConflicts: choice.id }));
        list.append(btn);
      }
      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'button secondary';
      dismissBtn.textContent = t('Dismiss');
      dismissBtn.addEventListener('click', () => {
        state.pendingFilePayload = null;
        clearSelectionBox(panel);
        if (panel === 'audit') {
          setAuditMessage(auditState.jobId ? 'The previous review has been preserved.' : 'Audit flags identify cases for human review; they do not automatically replace the tender header category.');
        } else {
          setItemsMessage(itemsState.jobId ? 'The previous review has been preserved.' : 'Paste or upload items to see possible categories.');
        }
      });
      box.append(list, dismissBtn);
      return;
    } else if (kind === 'worker_recovery') {
      heading.textContent = t('Background worker restarted');
      desc.textContent = t('Your recorded decisions and visible page are still on screen, but the worker’s stored rows for pagination and full export were cleared. Reload the previous input to restore pagination and full CSV export while keeping your decisions.');
      if (prompt.canReload) {
        const reloadBtn = document.createElement('button');
        reloadBtn.type = 'button';
        reloadBtn.className = 'selection-choice-btn';
        reloadBtn.dataset.selectionValue = 'reload_previous';
        reloadBtn.textContent = t('Reload previous input and keep decisions');
        reloadBtn.addEventListener('click', () => {
          const saved = itemsState.lastCompletedInput;
          clearSelectionBox('items');
          if (!saved) return;
          if (saved.kind === 'paste') {
            dispatchPasteRun({
              textOverride: saved.input.text,
              mlContextOverride: saved.input.mlContext,
              runMixedAlertOverride: saved.input.runMixedAlert,
              preserveDecisions: true,
            });
          } else if (saved.kind === 'file') {
            dispatchFileRun('items', saved.input.payload, saved.input.extraOptions, { preserveDecisions: true });
          }
        });
        list.append(reloadBtn);
      }
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'button secondary';
    dismissBtn.textContent = t('Dismiss');
    dismissBtn.addEventListener('click', () => {
      state.pendingFilePayload = null;
      clearSelectionBox(panel);
      if (panel === 'audit') {
        setAuditMessage(auditState.jobId ? 'The previous review has been preserved.' : 'Audit flags identify cases for human review; they do not automatically replace the tender header category.');
      } else {
        setItemsMessage(itemsState.jobId ? 'The previous review has been preserved.' : 'Paste or upload items to see possible categories.');
      }
    });

    box.append(heading, desc, list, dismissBtn);
  }

  async function resolveSelection(panel, resolution) {
    const state = panel === 'audit' ? auditState : itemsState;
    const pending = state.pendingFilePayload;
    if (!pending) {
      clearSelectionBox(panel);
      return;
    }
    clearSelectionBox(panel);
    await dispatchFileRun(panel, pending, resolution);
  }

  function cancelPendingWorkerRun(panel) {
    const isAudit = panel === 'audit';
    const state = isAudit ? auditState : itemsState;
    const w = isAudit ? auditWorker : itemsWorker;
    if (state.activeRunId && w) {
      w.postMessage({ type: 'cancel', requestId: state.activeRunId });
    }
    state.activeRunId = null;
  }

  async function dispatchPasteRun(opts = {}) {
    const intent = ++itemsState.intentSeq;
    cancelPendingWorkerRun('items');
    const text = opts.textOverride ?? ($('#items-textarea')?.value ?? '');
    if (!text.trim()) {
      setItemsBusy(false);
      setItemsProgress(null);
      setItemsMessage('Enter at least one line item description.', true);
      $('#items-textarea')?.focus();
      return;
    }
    clearSelectionBox('items');
    itemsState.pendingFilePayload = null;
    setItemsBusy(true);
    setItemsProgress({ stage: 'parsing', done: 0, total: 0 });
    setItemsMessage('Analyzing pasted line items locally…');

    const mlContext = opts.mlContextOverride ?? readMlContextForm();
    const runMixedAlert = opts.runMixedAlertOverride ?? ($('#items-run-mixed')?.checked ?? true);

    await ensureItemsMetadata();
    if (intent !== itemsState.intentSeq) return;

    const reqId = nextRequestId('items-paste');
    itemsState.activeRunId = reqId;
    itemsState.pendingRunMeta = {
      kind: 'paste',
      input: { text, mlContext, runMixedAlert },
      preserveDecisions: Boolean(opts.preserveDecisions),
    };
    requestOrigins.set(reqId, { panel: 'items', kind: 'run' });

    const w = ensureWorker('items');
    w.postMessage({
      type: 'run_paste',
      requestId: reqId,
      text,
      mlContext,
      runMixedAlert,
    });
  }

  async function dispatchFileRun(panel, payload, extraOptions = {}, runOpts = {}) {
    const isAudit = panel === 'audit';
    const state = isAudit ? auditState : itemsState;
    const intent = ++state.intentSeq;
    cancelPendingWorkerRun(panel);

    if (payload.file && payload.file.size > DEFAULT_MAX_FILE_BYTES) {
      if (isAudit) {
        setAuditBusy(false);
        setAuditMessage(
          () => formatPreservedError('The file exceeds the maximum supported size.', '', Boolean(auditState.jobId)),
          true,
        );
      } else {
        setItemsProgress(null);
        setItemsBusy(false);
        setItemsMessage(
          () => formatPreservedError('The file exceeds the maximum supported size.', '', Boolean(itemsState.jobId)),
          true,
        );
      }
      return;
    }

    if (isAudit) {
      auditState.pendingFilePayload = payload;
      clearSelectionBox('audit');
      setAuditBusy(true);
      setAuditMessage('Running local coded-file audit…');
    } else {
      itemsState.pendingFilePayload = payload;
      clearSelectionBox('items');
      setItemsBusy(true);
      setItemsProgress({ stage: 'parsing', done: 0, total: 0 });
      setItemsMessage('Reading and reviewing file locally…');
    }

    if (!isAudit) {
      await ensureItemsMetadata();
      if (intent !== state.intentSeq) return;
    }

    let buffer;
    try {
      if (payload.file) {
        buffer = await payload.file.arrayBuffer();
      } else if (typeof payload.rawText === 'string') {
        buffer = new TextEncoder().encode(payload.rawText).buffer;
      } else {
        throw new Error('Unsupported input payload.');
      }
    } catch {
      if (intent !== state.intentSeq) return;
      const hasPrev = isAudit ? Boolean(auditState.jobId) : Boolean(itemsState.jobId);
      if (isAudit) {
        setAuditBusy(false);
        setAuditMessage(() => formatPreservedError('Could not read the file.', '', hasPrev), true);
      } else {
        setItemsProgress(null);
        setItemsBusy(false);
        setItemsMessage(() => formatPreservedError('Could not read the file.', '', hasPrev), true);
      }
      return;
    }

    if (intent !== state.intentSeq) return;

    const reqId = nextRequestId(isAudit ? 'audit-file' : 'items-file');
    requestOrigins.set(reqId, { panel, kind: 'run' });

    if (isAudit) {
      auditState.activeRunId = reqId;
    } else {
      itemsState.activeRunId = reqId;
      itemsState.pendingRunMeta = {
        kind: 'file',
        input: { payload, extraOptions: { ...extraOptions } },
        preserveDecisions: Boolean(runOpts.preserveDecisions),
      };
    }

    const options = {
      mode: isAudit ? 'audit' : 'review',
      singleBasket: Boolean(payload.singleBasket),
      selectedReleaseIndex: extraOptions.selectedReleaseIndex ?? null,
      resolveConflicts: extraOptions.resolveConflicts ?? null,
    };
    if (!isAudit) {
      options.runMixedAlert = payload.runMixedAlert ?? true;
    }

    const w = ensureWorker(panel);
    w.postMessage(
      {
        type: 'run_file',
        requestId: reqId,
        fileKind: payload.fileKind,
        fileName: payload.fileName,
        buffer,
        options,
      },
      [buffer],
    );
  }

  function requestPage(pageNum) {
    if (!itemsState.jobId) return;
    if (itemsState.workerLostJob) {
      renderWorkerRecoveryPrompt();
      return;
    }
    const pageSize = Math.min(200, Math.max(1, Number($('#items-page-size')?.value) || 50));
    const reqId = nextRequestId('items-page');
    itemsState.activePageReqId = reqId;
    requestOrigins.set(reqId, { panel: 'items', kind: 'page' });

    const w = ensureWorker('items');
    w.postMessage({
      type: 'get_page',
      requestId: reqId,
      jobId: itemsState.jobId,
      basketKey: itemsState.filter.basketKey || null,
      filter: {
        status: itemsState.filter.status || '',
        segment: itemsState.filter.segment || '',
        mixedSegment: itemsState.filter.mixedSegment || '',
        search: itemsState.filter.search || '',
      },
      page: pageNum,
      pageSize,
    });
  }

  function requestItemsExport() {
    if (!itemsState.jobId) return;
    if (itemsState.workerLostJob) {
      renderWorkerRecoveryPrompt();
      return;
    }
    const reqId = nextRequestId('items-export');
    itemsState.activeExportReqId = reqId;
    requestOrigins.set(reqId, { panel: 'items', kind: 'export' });
    const w = ensureWorker('items');
    w.postMessage({
      type: 'get_export_data',
      requestId: reqId,
      jobId: itemsState.jobId,
    });
  }

  function cancelActiveRun(panel) {
    const isAudit = panel === 'audit';
    const state = isAudit ? auditState : itemsState;
    const w = isAudit ? auditWorker : itemsWorker;
    state.intentSeq += 1;
    if (state.activeRunId && w) {
      w.postMessage({ type: 'cancel', requestId: state.activeRunId });
      return;
    }
    // Cancelled before posting to worker (e.g. during metadata fetch or file.arrayBuffer())
    state.activeRunId = null;
    if (isAudit) {
      setAuditBusy(false);
      setAuditMessage(() => (
        auditState.jobId
          ? `${t('Audit cancelled.')} ${t('The previous review has been preserved.')}`
          : t('Audit cancelled.')
      ));
    } else {
      itemsState.pendingRunMeta = null;
      setItemsProgress(null);
      setItemsBusy(false);
      setItemsMessage(() => (
        itemsState.jobId
          ? `${t('Processing cancelled.')} ${t('The previous review has been preserved.')}`
          : t('Processing cancelled.')
      ));
    }
  }

  function handleWorkerMessage(event) {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    const origin = requestOrigins.get(msg.requestId);
    if (!origin) return;

    const { panel, kind } = origin;
    const isAudit = panel === 'audit';

    if (msg.type === 'progress') {
      if (panel === 'items' && msg.requestId === itemsState.activeRunId) {
        setItemsProgress({ stage: msg.stage, done: msg.done, total: msg.total });
      }
      return;
    }

    // Terminal or interactive response for this requestId
    requestOrigins.delete(msg.requestId);

    if (msg.type === 'needs_selection') {
      if (isAudit) {
        if (msg.requestId !== auditState.activeRunId) return;
        auditState.activeRunId = null;
        setAuditBusy(false);
        auditState.selectionPrompt = {
          kind: msg.kind,
          choices: msg.choices ?? msg.selectionRequired?.choices ?? msg.conflict?.choices ?? [],
          allowAll: msg.allowAll ?? msg.selectionRequired?.allowAll,
          hasDuplicateOcid: msg.hasDuplicateOcid ?? msg.selectionRequired?.hasDuplicateOcid,
          conflicts: msg.conflicts ?? msg.conflict?.conflicts ?? [],
        };
        setAuditMessage('Selection required before auditing the file.');
        renderSelectionBox('audit');
      } else {
        if (msg.requestId !== itemsState.activeRunId) return;
        itemsState.activeRunId = null;
        setItemsProgress(null);
        setItemsBusy(false);
        itemsState.selectionPrompt = {
          kind: msg.kind,
          choices: msg.choices ?? msg.selectionRequired?.choices ?? msg.conflict?.choices ?? [],
          allowAll: msg.allowAll ?? msg.selectionRequired?.allowAll,
          hasDuplicateOcid: msg.hasDuplicateOcid ?? msg.selectionRequired?.hasDuplicateOcid,
          conflicts: msg.conflicts ?? msg.conflict?.conflicts ?? [],
        };
        setItemsMessage('Selection required before reviewing the file.');
        renderSelectionBox('items');
      }
      return;
    }

    if (msg.type === 'cancelled') {
      if (isAudit) {
        if (msg.requestId !== auditState.activeRunId) return;
        auditState.activeRunId = null;
        setAuditBusy(false);
        setAuditMessage(() => (
          auditState.jobId
            ? `${t('Audit cancelled.')} ${t('The previous review has been preserved.')}`
            : t('Audit cancelled.')
        ));
      } else {
        if (msg.requestId !== itemsState.activeRunId) return;
        itemsState.activeRunId = null;
        setItemsProgress(null);
        setItemsBusy(false);
        setItemsMessage(() => (
          itemsState.jobId
            ? `${t('Processing cancelled.')} ${t('The previous review has been preserved.')}`
            : t('Processing cancelled.')
        ));
      }
      return;
    }

    if (msg.type === 'error') {
      if (kind === 'run') {
        if (isAudit) {
          if (msg.requestId !== auditState.activeRunId) return;
          auditState.activeRunId = null;
          setAuditBusy(false);
          setAuditMessage(
            () => formatPreservedError(msg.messageKey || 'Could not audit the file.', msg.detail, Boolean(auditState.jobId)),
            true,
          );
        } else {
          if (msg.requestId !== itemsState.activeRunId) return;
          itemsState.activeRunId = null;
          itemsState.pendingRunMeta = null;
          setItemsProgress(null);
          setItemsBusy(false);
          setItemsMessage(
            () => formatPreservedError(msg.messageKey || 'Could not review the input.', msg.detail, Boolean(itemsState.jobId)),
            true,
          );
        }
      } else if (kind === 'page' && msg.requestId === itemsState.activePageReqId) {
        itemsState.activePageReqId = null;
        if (msg.code === 'UNKNOWN_JOB' && itemsState.jobId) {
          renderWorkerRecoveryPrompt(msg.detail);
        }
      } else if (kind === 'export' && msg.requestId === itemsState.activeExportReqId) {
        itemsState.activeExportReqId = null;
        if (msg.code === 'UNKNOWN_JOB' && itemsState.jobId) {
          renderWorkerRecoveryPrompt(msg.detail);
        } else {
          setItemsMessage(() => t(msg.messageKey || 'Could not export the review.'), true);
        }
      }
      return;
    }

    if (msg.type === 'complete') {
      if (isAudit || msg.mode === 'audit') {
        if (msg.requestId !== auditState.activeRunId) return;
        auditState.activeRunId = null;
        auditState.pendingFilePayload = null;
        setAuditBusy(false);
        clearSelectionBox('audit');
        auditState.jobId = msg.jobId;
        auditWorker?.postMessage({ type: 'activate_job', jobId: msg.jobId, requestId: msg.requestId });
        auditState.summary = msg.summary || {};
        auditState.baskets = Array.isArray(msg.baskets) ? msg.baskets : [];
        auditState.warnings = Array.isArray(msg.warnings) ? msg.warnings : [];
        auditState.page = 1;
        auditState.notes.clear();
        setAuditMessage(() => {
          return t('Review the flagged cases against the tender documents.') + warningSuffix(auditState.warnings);
        });
        renderAuditResults();
      } else {
        if (msg.requestId !== itemsState.activeRunId) return;
        const runMeta = itemsState.pendingRunMeta;
        itemsState.activeRunId = null;
        itemsState.pendingFilePayload = null;
        itemsState.pendingRunMeta = null;
        itemsState.workerLostJob = false;
        if (runMeta?.input) {
          itemsState.lastCompletedInput = { kind: runMeta.kind, input: runMeta.input };
        }
        setItemsProgress(null);
        setItemsBusy(false);
        clearSelectionBox('items');

        itemsState.jobId = msg.jobId;
        itemsWorker?.postMessage({ type: 'activate_job', jobId: msg.jobId, requestId: msg.requestId });
        itemsState.manifestVersion = msg.manifestVersion || '';
        itemsState.summary = msg.summary || {};
        itemsState.baskets = Array.isArray(msg.baskets) ? msg.baskets : [];
        itemsState.warnings = Array.isArray(msg.warnings) ? msg.warnings : [];
        if (!runMeta?.preserveDecisions) {
          itemsState.decisions.clear();
        }
        itemsState.filter = { basketKey: null, status: '', segment: '', mixedSegment: '', search: '' };
        itemsState.currentPage = msg.firstPage || { page: 1, pageSize: 50, total: 0, totalPages: 1, items: [] };

        resetFilterControls();
        setItemsMessage(() => {
          const s = itemsState.summary;
          const totalItems = s.itemCount ?? 0;
          const bCount = s.basketCount ?? itemsState.baskets.length;
          const warnSuffix = warningSuffix(itemsState.warnings);
          if (runMeta?.preserveDecisions) {
            return getLanguage() === 'es'
              ? `Se recargaron los ítems (${fmtNum(totalItems)}). Se conservaron tus decisiones.${warnSuffix}`
              : `Reloaded the items (${fmtNum(totalItems)}) and kept your decisions.${warnSuffix}`;
          }
          return getLanguage() === 'es'
            ? `${fmtNum(totalItems)} ${totalItems === 1 ? 'ítem revisado' : 'ítems revisados'} en ${fmtNum(bCount)} ${bCount === 1 ? 'grupo' : 'grupos'}.${warnSuffix}`
            : `${fmtNum(totalItems)} ${totalItems === 1 ? 'item reviewed' : 'items reviewed'} across ${fmtNum(bCount)} ${bCount === 1 ? 'group' : 'groups'}.${warnSuffix}`;
        });
        renderItemsResults();
      }
      return;
    }

    if (msg.type === 'page') {
      if (msg.requestId !== itemsState.activePageReqId || msg.jobId !== itemsState.jobId) return;
      itemsState.activePageReqId = null;
      itemsState.currentPage = normalizePagePayload(msg);
      renderItemsTable();
      renderPagination();
      return;
    }

    if (msg.type === 'export_data') {
      if (msg.requestId !== itemsState.activeExportReqId || msg.jobId !== itemsState.jobId) return;
      itemsState.activeExportReqId = null;
      const csv = buildItemExportCsv(
        Array.isArray(msg.baskets) ? msg.baskets : itemsState.baskets,
        Array.isArray(msg.items) ? msg.items : [],
        itemsState.decisions,
        segmentLabelMap(),
      );
      triggerCsvDownload(csv, 'compras-py-items-review.csv');
    }
  }

  function resetFilterControls() {
    const basketWrap = $('#items-basket-filter-wrap');
    const basketSelect = $('#items-basket-filter');
    if (basketWrap && basketSelect) {
      if (itemsState.baskets.length > 1) {
        basketWrap.hidden = false;
        const frag = document.createDocumentFragment();
        const allOpt = document.createElement('option');
        allOpt.value = '';
        allOpt.textContent = t('All baskets');
        frag.append(allOpt);
        for (const b of itemsState.baskets) {
          const opt = document.createElement('option');
          opt.value = b.basketKey;
          opt.textContent = `${b.sourceLabel} (${fmtNum(b.itemCount ?? 0)})`;
          frag.append(opt);
        }
        replaceContents(basketSelect, frag);
        basketSelect.value = '';
      } else {
        basketWrap.hidden = true;
        replaceContents(basketSelect);
      }
    }
    const statusSel = $('#items-filter-status');
    const segSel = $('#items-filter-segment');
    const searchInput = $('#items-filter-search');
    const sizeSel = $('#items-page-size');
    if (statusSel) statusSel.value = '';
    if (segSel) segSel.value = '';
    if (searchInput) searchInput.value = '';
    if (sizeSel) sizeSel.value = String(itemsState.currentPage.pageSize || 50);
  }

  function updateItemsDecisionProgress() {
    const el = $('#items-progress');
    if (!el || !itemsState.summary) return;
    let decided = 0;
    for (const entry of itemsState.decisions.values()) {
      if (entry?.decision) decided += 1;
    }
    const total = itemsState.summary.itemCount ?? 0;
    el.textContent = getLanguage() === 'es'
      ? `${fmtNum(decided)} de ${fmtNum(total)} ítems con decisión`
      : `${fmtNum(decided)} of ${fmtNum(total)} items have a decision`;
  }

  function routeBadgeLabel(route) {
    return route === 'context'
      ? t('Used item descriptions and tender details')
      : t('Used item descriptions');
  }

  function renderBasketsSummary() {
    const container = $('#items-baskets-summary');
    if (!container) return;
    replaceContents(container);

    const activeBasketKey = itemsState.filter.basketKey;
    const toDisplay = activeBasketKey
      ? itemsState.baskets.filter((b) => b.basketKey === activeBasketKey)
      : itemsState.baskets.slice(0, 5);

    const frag = document.createDocumentFragment();
    for (const basket of toDisplay) {
      const card = document.createElement('article');
      card.className = 'basket-card';
      card.dataset.basketKey = basket.basketKey;

      const header = document.createElement('div');
      header.className = 'basket-card-header';

      const title = document.createElement('h3');
      title.className = 'basket-card-title';
      title.textContent = basket.sourceKind === 'paste' && !basket.title
        ? t('Pasted items')
        : basket.sourceLabel || basket.basketKey;
      const basketTitle = basket.title || basket.mlContext?.title || '';
      if (basketTitle && basketTitle !== basket.sourceLabel) {
        const sub = document.createElement('span');
        sub.className = 'row-identity';
        sub.lang = 'es';
        sub.textContent = basketTitle;
        title.append(sub);
      }

      header.append(title);
      if (basket.contextStatus !== 'partial_fallback') header.append(makePill(routeBadgeLabel(basket.route)));
      card.append(header);
      if (basket.contextStatus === 'partial_fallback') {
        const note = document.createElement('p');
        note.className = 'basket-audit-preview';
        note.textContent = t('Some tender details are missing. This review uses the item descriptions.');
        card.append(note);
      }

      // Normalize predictedSegmentCounts (array of { code, count, topSuggestedCount } or map)
      const rawSegs = basket.predictedSegmentCounts;
      const segEntries = Array.isArray(rawSegs)
        ? rawSegs.filter((s) => s && s.count > 0).map((s) => [s.code, s.count, s.topSuggestedCount ?? 0])
        : (rawSegs && typeof rawSegs === 'object'
          ? Object.entries(rawSegs).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]).map(([code, count]) => [code, count, 0])
          : []);

      const ic = basket.itemCount ?? 0;
      const usableCount = basket.usableItemCount ?? ic;
      const computedSug = segEntries.reduce((acc, [, , topSug]) => acc + topSug, 0);
      const sc = basket.suggestionCount ?? computedSug;
      const uc = basket.unusableCount ?? Math.max(0, ic - usableCount);
      const rc = basket.reviewCount ?? Math.max(0, usableCount - sc);

      const statsLine = document.createElement('p');
      statsLine.className = 'basket-stats-line';
      statsLine.textContent = getLanguage() === 'es'
        ? `${fmtNum(ic)} ítems · ${fmtNum(sc)} con sugerencia · ${fmtNum(rc)} para revisar${uc ? ` · ${fmtNum(uc)} necesitan más descripción` : ''}`
        : `${fmtNum(ic)} items · ${fmtNum(sc)} with a suggestion · ${fmtNum(rc)} to review${uc ? ` · ${fmtNum(uc)} need more description` : ''}`;
      card.append(statsLine);

      const ma = basket.mixedAlert;
      const hasMixedCue = Boolean(ma?.eligible && ma?.alert);
      const contributors = ma?.contributingSegments?.filter((entry) => entry?.code && entry.count > 0) ?? [];
      // The alert and the item results use the same description predictions on this route.
      // On the context route, keep both rows because they can represent different items.
      const sameSegmentLists = basket.route === 'desc' && hasMixedCue && contributors.length > 0;

      // Predicted segment breakdown chips (click to drill down)
      if (segEntries.length > 0 && !sameSegmentLists) {
        const chips = document.createElement('div');
        chips.className = 'basket-segment-chips';
        segEntries.slice(0, 8).forEach(([code, count]) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          const isSelected = itemsState.filter.segment === code
            && (!activeBasketKey || activeBasketKey === basket.basketKey);
          btn.setAttribute('aria-pressed', String(isSelected));
          btn.dataset.filterSegment = code;
          btn.textContent = `${segmentDisplay(code)} (${fmtNum(count)})`;
          btn.addEventListener('click', () => {
            const nextSeg = itemsState.filter.segment === code ? '' : code;
            itemsState.filter.segment = nextSeg;
            itemsState.filter.mixedSegment = '';
            const segSel = $('#items-filter-segment');
            if (segSel) segSel.value = nextSeg;
            if (itemsState.baskets.length > 1 && nextSeg) {
              itemsState.filter.basketKey = basket.basketKey;
              const bSel = $('#items-basket-filter');
              if (bSel) bSel.value = basket.basketKey;
            }
            renderBasketsSummary();
            focusSegmentChip(basket.basketKey, 'filterSegment', code);
            requestPage(1);
          });
          chips.append(btn);
        });
        card.append(chips);
      }

      // Mixed-basket cue box
      const isSmallBasket = usableCount >= 2 && usableCount <= 5;
      if (hasMixedCue) {
        const alertBox = document.createElement('div');
        alertBox.className = 'mixed-alert-box';
        const strong = document.createElement('strong');
        strong.textContent = t('Items may span several categories');
        const p1 = document.createElement('p');
        p1.textContent = t('Compare the individual items before choosing a category for the whole tender.');
        alertBox.append(strong, p1);
        if (contributors.length > 0) {
          const contribLabel = document.createElement('p');
          contribLabel.textContent = t(sameSegmentLists
            ? 'Categories behind this alert'
            : 'Categories behind this alert, based on the descriptions');
          alertBox.append(contribLabel);
          const contribChips = document.createElement('div');
          contribChips.className = 'basket-segment-chips';
          contributors.slice(0, 8).forEach((entry) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            const isSelected = (itemsState.filter.mixedSegment === entry.code
              || (sameSegmentLists && itemsState.filter.segment === entry.code))
              && (!activeBasketKey || activeBasketKey === basket.basketKey);
            btn.setAttribute('aria-pressed', String(isSelected));
            btn.dataset.mixedSegment = entry.code;
            btn.textContent = `${segmentDisplay(entry.code)} (${fmtNum(entry.count)})`;
            btn.addEventListener('click', () => {
              const nextMixed = isSelected ? '' : entry.code;
              itemsState.filter.mixedSegment = nextMixed;
              itemsState.filter.segment = '';
              const segSel = $('#items-filter-segment');
              if (segSel) segSel.value = '';
              if (itemsState.baskets.length > 1 && nextMixed) {
                itemsState.filter.basketKey = basket.basketKey;
                const bSel = $('#items-basket-filter');
                if (bSel) bSel.value = basket.basketKey;
              }
              renderBasketsSummary();
              focusSegmentChip(basket.basketKey, 'mixedSegment', entry.code);
              requestPage(1);
            });
            contribChips.append(btn);
          });
          const activeSegment = itemsState.filter.mixedSegment || (sameSegmentLists && itemsState.filter.segment);
          if (activeSegment) {
            const clearBtn = document.createElement('button');
            clearBtn.type = 'button';
            clearBtn.dataset.clearMixedSegment = 'true';
            clearBtn.textContent = t('Show all items');
            clearBtn.addEventListener('click', () => {
              itemsState.filter.mixedSegment = '';
              if (sameSegmentLists) {
                itemsState.filter.segment = '';
                const segSel = $('#items-filter-segment');
                if (segSel) segSel.value = '';
              }
              renderBasketsSummary();
              focusSegmentChip(basket.basketKey, 'mixedSegment', activeSegment);
              requestPage(1);
            });
            contribChips.append(clearBtn);
          }
          alertBox.append(contribChips);
        }
        if (isSmallBasket || ma.smallBasketCaveat) {
          const p2 = document.createElement('p');
          p2.textContent = t('With 2–5 items this alert can miss mixed groups. Review the items one by one.');
          alertBox.append(p2);
        }
        card.append(alertBox);
      } else if (ma?.eligible && !ma?.alert && (isSmallBasket || ma.smallBasketCaveat)) {
        const note = document.createElement('p');
        note.className = 'basket-audit-preview';
        note.textContent = t('Review small groups item by item, even when there is no alert.');
        card.append(note);
      } else if (ma === null && ($('#items-run-mixed')?.checked ?? true) && (!basketTitle || usableCount < 2)) {
        const note = document.createElement('p');
        note.className = 'basket-audit-preview';
        note.textContent = t('Add a tender title and at least two usable item descriptions to check for mixed categories.');
        card.append(note);
      }

      // Separate coded-audit preview when coded metadata is present in the uploaded file
      if (basket.audit?.status === 'available') {
        const preview = document.createElement('div');
        preview.className = 'basket-audit-preview';
        const posLabel = t(ARCHIVE_POSITION_LABELS[basket.audit.archivePosition]);
        preview.textContent = getLanguage() === 'es'
          ? `Comparación de códigos · ${posLabel}. Usá «Verificar códigos» para ver el detalle.`
          : `Code comparison · ${posLabel}. Open “Check codes” for details.`;
        card.append(preview);
      }

      frag.append(card);
    }

    if (!activeBasketKey && itemsState.baskets.length > 5) {
      const more = document.createElement('p');
      more.className = 'field-hint';
      more.textContent = getLanguage() === 'es'
        ? `Mostrando 5 de ${fmtNum(itemsState.baskets.length)} canastas. Usá el filtro «Canasta» para inspeccionar una licitación específica.`
        : `Showing 5 of ${fmtNum(itemsState.baskets.length)} baskets. Use the “Basket” filter to inspect a specific tender.`;
      frag.append(more);
    }

    container.append(frag);
  }

  function focusSegmentChip(basketKey, dataKey, code) {
    const cards = document.querySelectorAll('#items-baskets-summary [data-basket-key]');
    const card = Array.from(cards).find((element) => element.dataset.basketKey === basketKey);
    const buttons = card?.querySelectorAll('.basket-segment-chips button') ?? [];
    Array.from(buttons).find((button) => button.dataset[dataKey] === code)?.focus({ preventScroll: true });
  }

  function renderItemsTable() {
    const body = $('#items-body');
    if (!body) return;
    replaceContents(body);

    const pageItems = itemsState.currentPage.items || [];
    if (pageItems.length === 0) {
      const tr = document.createElement('tr');
      tr.setAttribute('role', 'row');
      const td = document.createElement('td');
      td.setAttribute('role', 'cell');
      td.colSpan = 3;
      td.textContent = t('No line items match the current filters.');
      tr.append(td);
      body.append(tr);
      return;
    }

    const basketByKey = new Map(itemsState.baskets.map((b) => [b.basketKey, b]));
    const frag = document.createDocumentFragment();

    for (const item of pageItems) {
      const tr = document.createElement('tr');
      tr.setAttribute('role', 'row');
      tr.dataset.rowKey = item.rowKey;

      // Column 1: Item description + identity + route tag
      const itemCell = makeCell('Item', t);
      const descSpan = document.createElement('span');
      descSpan.textContent = item.description || t('(Empty description)');
      if (item.description) descSpan.lang = 'es';
      itemCell.append(descSpan);

      const basket = basketByKey.get(item.basketKey);
      const idParts = [];
      if (itemsState.baskets.length > 1 && basket?.sourceLabel) {
        idParts.push(basket.sourceLabel);
      }
      idParts.push(`${t('Item row')} ${fmtNum(item.sourceOrdinal)}`);
      if (item.sourceId) idParts.push(`ID ${item.sourceId}`);
      const identity = document.createElement('span');
      identity.className = 'row-identity';
      identity.textContent = idParts.join(' · ');
      itemCell.append(identity);

      if (item.route && itemsState.baskets.length > 1) {
        const routeTag = document.createElement('span');
        routeTag.className = 'item-route-tag';
        routeTag.textContent = routeBadgeLabel(item.route);
        itemCell.append(routeTag);
      }

      if (item.usable === false) {
        const warn = document.createElement('span');
        warn.className = 'row-warning';
        warn.textContent = t('Not enough recognizable text for segment suggestions.');
        itemCell.append(warn);
      }

      // Column 2: Model alternatives (no probability language!)
      const altCell = makeCell('Segment alternatives', t);
      const hasSuggestion = item.status === 'suggestion';
      const statusLabel = item.usable === false
        ? 'No category suggestions'
        : hasSuggestion ? 'Suggestion available' : 'Review this item';
      altCell.append(makePill(t(statusLabel), hasSuggestion ? '' : 'caution'));

      const alts = Array.isArray(item.alternatives) ? item.alternatives : [];
      if (alts.length > 0) {
        const list = document.createElement('div');
        list.className = 'item-alt-list';
        for (const alt of alts) {
          const entry = document.createElement('div');
          entry.className = 'item-alt-entry';
          const fallbackLabel = getLanguage() === 'es'
            ? (alt.label_es ?? alt.label ?? '')
            : (alt.label ?? alt.label_es ?? '');
          const name = document.createElement('strong');
          name.textContent = segmentName(alt.code) || fallbackLabel || alt.code;
          const code = document.createElement('small');
          code.className = 'row-identity';
          code.textContent = `${t('DNCP code')} ${alt.code}`;
          entry.append(name, code);
          list.append(entry);
        }
        altCell.append(list);
      }

      // Column 3: Independent human decision (never pre-selected)
      const decCell = makeCell('Review decision', t);
      const saved = itemsState.decisions.get(item.rowKey) || { decision: '', note: '' };

      const select = document.createElement('select');
      select.setAttribute(
        'aria-label',
        getLanguage() === 'es'
          ? `Decisión para el ítem ${item.sourceOrdinal}`
          : `Decision for item ${item.sourceOrdinal}`,
      );

      const pendingOpt = document.createElement('option');
      pendingOpt.value = '';
      pendingOpt.textContent = t('Pending');
      select.append(pendingOpt);

      for (const alt of alts) {
        const opt = document.createElement('option');
        opt.value = alt.code;
        const fallbackLabel = getLanguage() === 'es'
          ? (alt.label_es ?? alt.label ?? '')
          : (alt.label ?? alt.label_es ?? '');
        opt.textContent = segmentDisplay(alt.code, fallbackLabel);
        select.append(opt);
      }

      const otherOpt = document.createElement('option');
      otherOpt.value = 'other';
      otherOpt.textContent = t('None of these / manual review');
      select.append(otherOpt);

      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.className = 'other-input';
      noteInput.maxLength = 500;
      noteInput.placeholder = t('Other segment or note (optional)');
      noteInput.setAttribute(
        'aria-label',
        getLanguage() === 'es'
          ? `Otro segmento o nota para el ítem ${item.sourceOrdinal}`
          : `Other segment or note for item ${item.sourceOrdinal}`,
      );

      select.value = saved.decision;
      noteInput.value = saved.note;
      noteInput.hidden = saved.decision !== 'other';

      select.addEventListener('change', () => {
        const nextVal = select.value;
        const existing = itemsState.decisions.get(item.rowKey) || { decision: '', note: '' };
        existing.decision = nextVal;
        itemsState.decisions.set(item.rowKey, existing);
        noteInput.hidden = nextVal !== 'other';
        updateItemsDecisionProgress();
      });

      noteInput.addEventListener('input', () => {
        const existing = itemsState.decisions.get(item.rowKey) || { decision: select.value, note: '' };
        existing.note = noteInput.value;
        itemsState.decisions.set(item.rowKey, existing);
      });

      decCell.append(select, noteInput);
      tr.append(itemCell, altCell, decCell);
      frag.append(tr);
    }

    body.append(frag);
  }

  function renderPagination() {
    const info = $('#items-page-info');
    const prev = $('#items-prev-page');
    const next = $('#items-next-page');
    const p = itemsState.currentPage;
    const totalPages = Math.max(1, p.totalPages || 1);
    const page = Math.min(Math.max(1, p.page || 1), totalPages);
    const total = p.total ?? 0;

    if (info) {
      const start = total === 0 ? 0 : (page - 1) * (p.pageSize || 50) + 1;
      const end = Math.min(total, start + (p.items?.length || 0) - 1);
      info.textContent = getLanguage() === 'es'
        ? `Página ${fmtNum(page)} de ${fmtNum(totalPages)} · mostrando ${fmtNum(start)}–${fmtNum(end)} de ${fmtNum(total)}`
        : `Page ${fmtNum(page)} of ${fmtNum(totalPages)} · showing ${fmtNum(start)}–${fmtNum(end)} of ${fmtNum(total)}`;
    }
    if (prev) prev.disabled = page <= 1;
    if (next) next.disabled = page >= totalPages;
  }

  function renderItemsResults() {
    const resultsWrap = $('#items-results');
    if (resultsWrap) resultsWrap.hidden = !itemsState.jobId;
    if (!itemsState.jobId) return;
    updateItemsDecisionProgress();
    renderBasketsSummary();
    renderItemsTable();
    renderPagination();
  }

  function renderAuditResults() {
    const resultsWrap = $('#audit-results');
    if (resultsWrap) resultsWrap.hidden = !auditState.jobId;
    if (!auditState.jobId) return;

    const baskets = auditState.baskets;
    let mixedCount = 0;
    let homoDisagree = 0;
    let mixedOutside = 0;
    let absentCount = 0;
    let qtyMissingCount = 0;
    let valChangeCount = 0;
    let comparableCount = 0;
    let tenderDiscrepancyCount = 0;

    for (const b of baskets) {
      const f = b.audit?.flags || {};
      if (f.mixedConfirmed) mixedCount += 1;
      if (f.homogeneousDisagreement) homoDisagree += 1;
      if (f.mixedOutsideComodes) mixedOutside += 1;
      if (f.archiveAbsent) absentCount += 1;
      if (f.quantityMissing) qtyMissingCount += 1;
      if (f.valueWinnersChange) valChangeCount += 1;
      if (hasComparableCategories(b.audit)) {
        comparableCount += 1;
        if (f.homogeneousDisagreement || f.mixedOutsideComodes || f.archiveAbsent) {
          tenderDiscrepancyCount += 1;
        }
      }
    }

    const summaryEl = $('#audit-summary-text');
    if (summaryEl) {
      const spanish = getLanguage() === 'es';
      const uncomparableCount = baskets.length - comparableCount;
      const parts = [];
      if (comparableCount) {
        const total = fmtNum(comparableCount);
        const differences = fmtNum(tenderDiscrepancyCount);
        parts.push(spanish
          ? `${total} ${comparableCount === 1 ? 'convocatoria comparable' : 'convocatorias comparables'} · ${differences} con posibles diferencias entre la categoría del llamado y los ítems.`
          : `${total} comparable ${comparableCount === 1 ? 'tender' : 'tenders'} · ${differences} with possible differences between the tender and item categories.`);
      }
      if (uncomparableCount) {
        const total = fmtNum(uncomparableCount);
        parts.push(spanish
          ? `No se pudieron comparar las categorías del llamado y los ítems en ${total} ${uncomparableCount === 1 ? 'convocatoria' : 'convocatorias'}.`
          : `Could not compare the tender and item categories in ${total} ${uncomparableCount === 1 ? 'tender' : 'tenders'}.`);
      }
      summaryEl.textContent = parts.join(' ') || t('There are no tenders in the file.');
    }

    const cardsEl = $('#audit-cards');
    if (cardsEl) {
      const stats = [
        [baskets.length, 'Tenders in the file'],
        [mixedCount, 'Several item categories'],
        [homoDisagree, 'All items in another category'],
        [mixedOutside, 'Tender category outside the most frequent item categories'],
        [absentCount, 'Tender category absent from the items'],
        [qtyMissingCount, 'Tenders with missing item quantities'],
      ];
      if (valChangeCount > 0) {
        stats.push([valChangeCount, 'Top categories by amount and item count differ']);
      }
      const frag = document.createDocumentFragment();
      for (const [num, labelKey] of stats) {
        const card = document.createElement('div');
        card.className = 'audit-stat-card';
        const strong = document.createElement('strong');
        strong.textContent = fmtNum(num);
        const span = document.createElement('span');
        span.textContent = t(labelKey);
        card.append(strong, span);
        frag.append(card);
      }
      replaceContents(cardsEl, frag);
    }

    const body = $('#audit-body');
    if (!body) return;
    replaceContents(body);
    const frag = document.createDocumentFragment();

    const pageSize = auditState.pageSize || 50;
    const total = baskets.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    auditState.page = Math.min(Math.max(1, auditState.page || 1), totalPages);
    const startIdx = (auditState.page - 1) * pageSize;
    const pageBaskets = baskets.slice(startIdx, startIdx + pageSize);

    for (const basket of pageBaskets) {
      const a = basket.audit || {};
      const f = a.flags || {};
      const v = a.value || {};
      const tr = document.createElement('tr');
      tr.setAttribute('role', 'row');
      tr.dataset.basketKey = basket.basketKey;

      // Col 1: Tender identity
      const tenderCell = makeCell('Tender', t);
      const labelEl = document.createElement('span');
      labelEl.textContent = basket.title || basket.sourceLabel || basket.basketKey;
      if (basket.title) labelEl.lang = 'es';
      tenderCell.append(labelEl);

      const idBits = [];
      const reference = basket.auditHeader?.ocid || basket.sourceLabel;
      if (reference && reference !== labelEl.textContent) {
        idBits.push(reference);
      }
      if (basket.auditHeader?.releaseId) {
        idBits.push(`ID ${basket.auditHeader.releaseId}`);
      }
      idBits.push(getLanguage() === 'es'
        ? `${fmtNum(a.itemCount ?? basket.itemCount ?? 0)} ítems (${fmtNum(a.classifiedItemCount ?? 0)} codificados)`
        : `${fmtNum(a.itemCount ?? basket.itemCount ?? 0)} items (${fmtNum(a.classifiedItemCount ?? 0)} classified)`);

      const idSpan = document.createElement('span');
      idSpan.className = 'row-identity';
      idSpan.textContent = idBits.join(' · ');
      tenderCell.append(idSpan);

      // Col 2: Header vs items breakdown
      const detailCell = makeCell('Header vs. items', t);
      if (a.status !== 'available') {
        const unavailable = document.createElement('span');
        unavailable.className = 'row-warning';
        unavailable.textContent = t('There is not enough information to compare the tender category and the item codes.');
        detailCell.append(unavailable);
      } else {
        const ul = document.createElement('ul');
        ul.className = 'audit-detail-list';

        const addLine = (labelKey, valueText) => {
          const li = document.createElement('li');
          const strong = document.createElement('strong');
          strong.textContent = t(labelKey);
          li.append(strong, document.createTextNode(` · ${valueText}`));
          ul.append(li);
        };

        const auditNameFor = (code, namesObj) => {
          const lang = getLanguage();
          const label = namesObj?.[lang] ?? namesObj?.es ?? namesObj?.en ?? segmentName(code);
          return label && label !== code ? `${label} (${code})` : String(code);
        };

        const headerText = a.archiveCode
          ? auditNameFor(a.archiveCode, a.archiveNames)
          : t('Not specified');
        addLine('Category in the file', headerText);
        addLine('Comparison with items', t(ARCHIVE_POSITION_LABELS[a.archivePosition]));

        const winners = Array.isArray(a.countWinners) ? a.countWinners : [];
        if (winners.length) {
          addLine('Most frequent item categories', winners.map((c) => auditNameFor(c, a.segmentNames?.[c])).join(' · '));
        }

        if (a.segmentCounts && typeof a.segmentCounts === 'object') {
          const segParts = Object.entries(a.segmentCounts)
            .sort((x, y) => y[1] - x[1])
            .map(([code, count]) => `${auditNameFor(code, a.segmentNames?.[code])} × ${fmtNum(count)}`);
          if (segParts.length) {
            addLine('Item categories', segParts.join(' · '));
          }
        }

        if (v.eligible) {
          const valWinners = v.winners.map((code) => auditNameFor(code, a.segmentNames?.[code])).join(' · ');
          const changed = v.winnerSetChanged
            ? t('different from the most frequent item categories')
            : t('matches the most frequent item categories');
          addLine('Check by amount', `${v.currency} · ${valWinners} (${changed})`);
        } else if (Array.isArray(v.ineligibleReasons) && v.ineligibleReasons.length) {
          const reasons = v.ineligibleReasons
            .map((r) => t(INELIGIBLE_REASON_LABELS[r]))
            .join(', ');
          addLine('Check by amount', `${t('Cannot calculate')} (${reasons})`);
        }
        detailCell.append(ul);
      }

      // Col 3: Flags + reviewer note
      const flagCell = makeCell('Flags and review note', t);
      const flagsWrap = document.createElement('div');
      flagsWrap.className = 'audit-flags-wrap';

      const flagSpecs = [
        [f.homogeneousDisagreement, 'All items in another category', 'emphasis'],
        [f.mixedOutsideComodes, 'The tender category is not among the most frequent categories of the coded items. Review the details.', 'emphasis'],
        [f.archiveAbsent, 'Tender category absent from the items', 'emphasis'],
        [f.mixedConfirmed, 'Items have more than one category', ''],
        [f.classificationIncomplete, 'Some item codes are missing or unrecognized', 'caution'],
        [f.quantityMissing, 'Some items are missing quantities', 'caution'],
        [f.valueWinnersChange, 'Top categories by amount and item count differ', 'caution'],
        [f.positiveQuantityValueWinnersChange, 'Check by amount differs when only positive quantities are used', 'caution'],
      ];
      let anyFlag = false;
      for (const [active, labelKey, variant] of flagSpecs) {
        if (active) {
          anyFlag = true;
          flagsWrap.append(makePill(t(labelKey), variant));
        }
      }
      if (!anyFlag && hasComparableCategories(a)) {
        flagsWrap.append(makePill(t('No differences flagged')));
      }
      flagCell.append(flagsWrap);

      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.className = 'other-input';
      noteInput.maxLength = 500;
      noteInput.placeholder = t('Reviewer note (optional)');
      noteInput.setAttribute(
        'aria-label',
        getLanguage() === 'es'
          ? `Nota de revisión para ${basket.sourceLabel || basket.basketKey}`
          : `Review note for ${basket.sourceLabel || basket.basketKey}`,
      );
      noteInput.value = auditState.notes.get(basket.basketKey) ?? '';
      noteInput.addEventListener('input', () => {
        auditState.notes.set(basket.basketKey, noteInput.value);
      });
      flagCell.append(noteInput);

      tr.append(tenderCell, detailCell, flagCell);
      frag.append(tr);
    }

    body.append(frag);

    const pagWrap = $('#audit-pagination');
    const pagInfo = $('#audit-page-info');
    const pagPrev = $('#audit-prev-page');
    const pagNext = $('#audit-next-page');
    if (pagWrap) pagWrap.hidden = total <= pageSize;
    if (pagInfo) {
      const start = total === 0 ? 0 : startIdx + 1;
      const end = Math.min(total, startIdx + pageBaskets.length);
      pagInfo.textContent = getLanguage() === 'es'
        ? `Página ${fmtNum(auditState.page)} de ${fmtNum(totalPages)} · mostrando ${fmtNum(start)}–${fmtNum(end)} de ${fmtNum(total)}`
        : `Page ${fmtNum(auditState.page)} of ${fmtNum(totalPages)} · showing ${fmtNum(start)}–${fmtNum(end)} of ${fmtNum(total)}`;
    }
    if (pagPrev) pagPrev.disabled = auditState.page <= 1;
    if (pagNext) pagNext.disabled = auditState.page >= totalPages;
  }

  function bindEventsOnce() {
    if (initialized) return;
    initialized = true;

    // Known buyer / proc datalist autofill
    const buyerSearch = $('#items-buyer-search');
    const procSearch = $('#items-proc-search');
    const buyerId = $('#items-buyer-id');
    const buyerName = $('#items-buyer-name');
    const sameProc = $('#items-same-proc');

    const applyPartyMatch = (inputEl, lookupMap, idSel, nameSel) => {
      const match = lookupMap.get(inputEl.value.trim());
      if (!match) return;
      const idInput = $(idSel);
      const nameInput = $(nameSel);
      if (idInput) idInput.value = match.id;
      if (nameInput) nameInput.value = match.name;
      if (idSel === '#items-buyer-id') syncSameProcFields();
    };

    buyerSearch?.addEventListener('change', () => applyPartyMatch(buyerSearch, buyerLookup, '#items-buyer-id', '#items-buyer-name'));
    buyerSearch?.addEventListener('input', () => applyPartyMatch(buyerSearch, buyerLookup, '#items-buyer-id', '#items-buyer-name'));
    procSearch?.addEventListener('change', () => applyPartyMatch(procSearch, procLookup, '#items-proc-id', '#items-proc-name'));
    procSearch?.addEventListener('input', () => applyPartyMatch(procSearch, procLookup, '#items-proc-id', '#items-proc-name'));

    sameProc?.addEventListener('change', syncSameProcFields);
    buyerId?.addEventListener('input', () => { if (sameProc?.checked) syncSameProcFields(); });
    buyerName?.addEventListener('input', () => { if (sameProc?.checked) syncSameProcFields(); });

    // Paste review & cancel
    $('#items-analyze')?.addEventListener('click', () => { dispatchPasteRun(); });
    $('#items-cancel')?.addEventListener('click', () => cancelActiveRun('items'));

    // Item basket example chips
    document.querySelectorAll('[data-item-example]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.itemExample;
        const example = ITEM_EXAMPLES[key];
        if (!example) return;
        const ta = $('#items-textarea');
        const titleEl = $('#items-context-title');
        if (ta) ta.value = example.items;
        if (titleEl) titleEl.value = example.title;
        // Clear party fields so the example cleanly demonstrates desc route + mixed-basket cue
        for (const sel of ['#items-buyer-search', '#items-buyer-id', '#items-buyer-name', '#items-proc-search', '#items-proc-id', '#items-proc-name']) {
          const el = $(sel);
          if (el) el.value = '';
        }
        savedManualProc = null;
        if (sameProc) {
          sameProc.checked = false;
          syncSameProcFields();
        }
        dispatchPasteRun();
      });
    });

    // Items file upload (CSV or OCDS JSON)
    function handleFileUpload(panel, file) {
      if (!file) return;
      const lower = file.name.toLowerCase();
      if (panel === 'audit') {
        const fileKind = lower.endsWith('.csv') || file.type === 'text/csv' ? 'csv' : 'ocds';
        dispatchFileRun('audit', {
          file,
          fileKind,
          fileName: file.name,
          singleBasket: $('#audit-single-basket')?.checked ?? false,
        });
      } else {
        const fileKind = lower.endsWith('.json') || file.type === 'application/json' ? 'ocds' : 'csv';
        dispatchFileRun('items', {
          file,
          fileKind,
          fileName: file.name,
          singleBasket: $('#items-single-basket')?.checked ?? false,
          runMixedAlert: $('#items-run-mixed')?.checked ?? true,
        });
      }
    }

    $('#items-file')?.addEventListener('change', (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      handleFileUpload('items', file);
    });

    // Items filters & pagination
    $('#items-basket-filter')?.addEventListener('change', (event) => {
      itemsState.filter.basketKey = event.target.value || null;
      itemsState.filter.mixedSegment = '';
      renderBasketsSummary();
      requestPage(1);
    });
    $('#items-filter-status')?.addEventListener('change', (event) => {
      itemsState.filter.status = event.target.value || '';
      requestPage(1);
    });
    $('#items-filter-segment')?.addEventListener('change', (event) => {
      itemsState.filter.segment = event.target.value || '';
      itemsState.filter.mixedSegment = '';
      renderBasketsSummary();
      requestPage(1);
    });
    $('#items-filter-search')?.addEventListener('input', (event) => {
      itemsState.filter.search = event.target.value.trim();
      clearTimeout(itemsState.searchTimer);
      itemsState.searchTimer = setTimeout(() => requestPage(1), 160);
    });
    $('#items-page-size')?.addEventListener('change', () => requestPage(1));
    $('#items-prev-page')?.addEventListener('click', () => {
      if ((itemsState.currentPage.page || 1) > 1) requestPage(itemsState.currentPage.page - 1);
    });
    $('#items-next-page')?.addEventListener('click', () => {
      if ((itemsState.currentPage.page || 1) < (itemsState.currentPage.totalPages || 1)) {
        requestPage(itemsState.currentPage.page + 1);
      }
    });
    $('#items-export-csv')?.addEventListener('click', requestItemsExport);

    // Coded Audit tab controls (zero ML models)
    $('#audit-file')?.addEventListener('change', (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      const lower = file.name.toLowerCase();
      const fileKind = lower.endsWith('.csv') || file.type === 'text/csv' ? 'csv' : 'ocds';
      dispatchFileRun('audit', {
        file,
        fileKind,
        fileName: file.name,
        singleBasket: $('#audit-single-basket')?.checked ?? false,
      });
    });

    $('#audit-sample-btn')?.addEventListener('click', () => {
      dispatchFileRun('audit', {
        rawText: SAMPLE_CODED_OCDS,
        fileKind: 'ocds',
        fileName: 'ejemplo-ocds-codificado.json',
        singleBasket: false,
      });
    });

    $('#audit-cancel')?.addEventListener('click', () => cancelActiveRun('audit'));

    $('#audit-prev-page')?.addEventListener('click', () => {
      if (auditState.page > 1) {
        auditState.page -= 1;
        renderAuditResults();
      }
    });
    $('#audit-next-page')?.addEventListener('click', () => {
      const totalPages = Math.max(1, Math.ceil(auditState.baskets.length / (auditState.pageSize || 50)));
      if (auditState.page < totalPages) {
        auditState.page += 1;
        renderAuditResults();
      }
    });

    $('#audit-export-csv')?.addEventListener('click', () => {
      if (!auditState.baskets.length) return;
      const csv = buildAuditExportCsv(auditState.baskets, auditState.notes);
      triggerCsvDownload(csv, 'compras-py-coded-audit.csv');
    });
  }

  function handleEarlyFile(panel, file) {
    bindEventsOnce();
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (panel === 'audit') {
      const fileKind = lower.endsWith('.csv') || file.type === 'text/csv' ? 'csv' : 'ocds';
      dispatchFileRun('audit', {
        file,
        fileKind,
        fileName: file.name,
        singleBasket: $('#audit-single-basket')?.checked ?? false,
      });
    } else {
      const fileKind = lower.endsWith('.json') || file.type === 'application/json' ? 'ocds' : 'csv';
      dispatchFileRun('items', {
        file,
        fileKind,
        fileName: file.name,
        singleBasket: $('#items-single-basket')?.checked ?? false,
        runMixedAlert: $('#items-run-mixed')?.checked ?? true,
      });
    }
  }

  return {
    onActivate(tabId) {
      bindEventsOnce();
      if (tabId === 'tab-items') {
        populateSegmentFilter();
        setItemsMessage(itemsState.noticeFn, itemsState.noticeError);
        ensureItemsMetadata();
      } else if (tabId === 'tab-audit') {
        setAuditMessage(auditState.noticeFn, auditState.noticeError);
      }
      // Note: tab-audit intentionally fetches zero ML assets and zero known-parties files.
    },
    handleEarlyFile,
    triggerAnalyze() {
      bindEventsOnce();
      dispatchPasteRun();
    },
    triggerAuditSample() {
      bindEventsOnce();
      $('#audit-sample-btn')?.click();
    },
    triggerItemExample(key) {
      bindEventsOnce();
      document.querySelector(`[data-item-example="${key}"]`)?.click();
    },
    onLanguageChange() {
      if (!initialized) return;
      populateSegmentFilter();
      setItemsMessage(itemsState.noticeFn, itemsState.noticeError);
      setAuditMessage(auditState.noticeFn, auditState.noticeError);
      if (itemsState.progressState) setItemsProgress(itemsState.progressState);
      if (itemsState.selectionPrompt) renderSelectionBox('items');
      if (auditState.selectionPrompt) renderSelectionBox('audit');
      if (itemsState.jobId) renderItemsResults();
      if (auditState.jobId) renderAuditResults();
    },
  };
}
