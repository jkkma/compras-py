import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PRECISION_UNAVAILABLE_MARKER,
  buildAuditExportCsv,
  buildItemExportCsv,
  classifyContextStatus,
  parseCsvRows,
  parseItemCsv,
  parseItemPaste,
  parseOcdsJson,
} from '../../site/import-parser.mjs';
import { auditCodedBasket } from '../../site/coded-audit.mjs';

test('parseItemPaste preserves source line ordinals, skips blanks, keeps duplicates, and isolates ML context', () => {
  const input = '\nGasoil tipo III\r\n\r\nGasoil tipo III\nLubricante 15W40\n';
  const res = parseItemPaste(input, {
    title: '  Adquisición de combustibles  ',
    buyerId: 'DNCP-SICP-CODE-1',
    buyerName: 'Ministerio de Obras Públicas',
    procId: 'DNCP-SICP-CODE-1',
    procName: 'Ministerio de Obras Públicas',
    classificationId: '15101505-001', // must be stripped!
    archiveCode: '15000000', // must be stripped!
  });
  assert.equal(res.ok, true);
  assert.equal(res.baskets.length, 1);
  assert.equal(res.items.length, 3);
  assert.deepEqual(res.items.map(i => i.sourceOrdinal), [2, 4, 5]);
  assert.deepEqual(res.items.map(i => i.ml.description), [
    'Gasoil tipo III',
    'Gasoil tipo III',
    'Lubricante 15W40',
  ]);
  assert.equal(classifyContextStatus(res.baskets[0].mlContext), 'complete');
  assert.equal('classificationId' in res.baskets[0].mlContext, false);
  assert.equal('archiveCode' in res.baskets[0].mlContext, false);
  assert.equal(res.baskets[0].auditHeader, null);
  assert.equal(res.items[0].audit, null);
});

test('parseItemPaste rejects empty/whitespace-only paste and classifies partial context', () => {
  const empty = parseItemPaste('   \n\r\n  ');
  assert.equal(empty.ok, false);
  assert.equal(empty.error.code, 'EMPTY_PASTE');

  assert.equal(classifyContextStatus({}), 'none');
  assert.equal(classifyContextStatus({ title: 'Combustibles' }), 'partial_fallback');
  assert.equal(classifyContextStatus({ title: 'T', buyerId: '1', buyerName: 'B' }), 'partial_fallback');
});

test('parseItemCsv handles quoted multiline cells, leading zeros, single-basket toggle, and strict ML/audit separation', () => {
  const csv = [
    'item_id,descripcion,codigo_catalogo,esquema,cantidad,precio_unitario,moneda,archive_code',
    '0001,"Gasoil\nTipo III",15101505-001,catalogoNivel5DNCP,100,8500,PYG,15000000',
    '0002,"Gasoil\nTipo III",15101505-001,catalogoNivel5DNCP,50,8500,PYG,15000000',
  ].join('\r\n');

  const indep = parseItemCsv(csv, { singleBasket: false, fileName: 'fuel.csv' });
  assert.equal(indep.ok, true);
  assert.equal(indep.baskets.length, 2);
  assert.equal(indep.items[0].sourceId, '0001');
  assert.equal(indep.items[1].sourceId, '0002');
  assert.equal(indep.items[0].sourceOrdinal, 2);
  assert.equal(indep.items[1].sourceOrdinal, 3);
  assert.equal(indep.items[0].ml.description, 'Gasoil\nTipo III');
  assert.deepEqual(Object.keys(indep.items[0].ml), ['description']);
  assert.equal(indep.items[0].audit.classificationId, '15101505-001');
  assert.equal(indep.baskets[0].auditHeader.archiveCode, '15000000');

  const grouped = parseItemCsv(csv, { singleBasket: true, fileName: 'fuel.csv' });
  assert.equal(grouped.ok, true);
  assert.equal(grouped.baskets.length, 1);
  assert.equal(grouped.baskets[0].itemCount, 2);
});

test('parseItemCsv flags conflicting tender metadata per group and supports explicit resolution', () => {
  const csv = [
    'tender_id,title,description',
    'pac:100,Título A,Tóner negro',
    'pac:100,Título B,Tóner color',
  ].join('\n');

  const unresolved = parseItemCsv(csv);
  assert.equal(unresolved.ok, false);
  assert.equal(unresolved.conflict.kind, 'csv_conflict');
  assert.equal(unresolved.conflict.totalConflicts, 1);
  assert.deepEqual(unresolved.conflict.choices.map(c => c.id), ['keep_first', 'split_independent']);

  const keepFirst = parseItemCsv(csv, { resolveConflicts: 'keep_first' });
  assert.equal(keepFirst.ok, true);
  assert.equal(keepFirst.baskets.length, 1);
  assert.equal(keepFirst.baskets[0].mlContext.title, 'Título A');
  assert.equal(keepFirst.warnings.length, 1);

  const split = parseItemCsv(csv, { resolveConflicts: 'split_independent' });
  assert.equal(split.ok, true);
  assert.equal(split.baskets.length, 2);
  assert.equal(split.baskets[1].mlContext.title, 'Título B');
});

test('parseItemCsv rejects invalid UTF-8 and malformed quotes', () => {
  const badUtf8 = new Uint8Array([0xff, 0xfe, 0x41]);
  const res1 = parseItemCsv(badUtf8);
  assert.equal(res1.ok, false);
  assert.equal(res1.error.code, 'INVALID_UTF8');

  const res2 = parseItemCsv('description\n"unclosed');
  assert.equal(res2.ok, false);
  assert.equal(res2.error.code, 'CSV_SYNTAX');
});

test('parseOcdsJson parses single release, isolates ML from coded/prohibited fields, and requires explicit selection on multi-release packages', () => {
  const release = {
    ocid: 'ocds-03ad3f-480001-1',
    id: 'rel-1',
    date: '2026-05-01T10:00:00-04:00',
    tag: ['tender'],
    buyer: { id: 'DNCP-SICP-CODE-21', name: 'Corte Suprema de Justicia (CSJ)' },
    tender: {
      title: 'Adquisición de combustibles',
      mainProcurementCategory: 'services', // prohibited!
      mainProcurementCategoryDetails: 'Bienes - Combustibles',
      procuringEntity: { id: 'DNCP-SICP-CODE-21', name: 'Corte Suprema de Justicia (CSJ)' },
      items: [
        {
          id: '001',
          description: 'Gasoil común',
          quantity: 1000,
          classification: { id: '15101505-001', scheme: 'catalogoNivel5DNCP', description: 'Gasoil - Diesel' },
          additionalClassifications: [{ id: '15101505', scheme: 'UNSPSC' }],
          unit: { name: 'Litro', value: { amount: 8500, currency: 'PYG' } },
        },
        {
          id: '002',
          description: 'Gasoil común', // duplicate description preserved
          classification: { id: '15101505-001', scheme: 'catalogoNivel5DNCP' },
        },
      ],
    },
  };

  const single = parseOcdsJson(JSON.stringify(release));
  assert.equal(single.ok, true);
  assert.equal(single.baskets.length, 1);
  assert.equal(single.items.length, 2);
  assert.equal(classifyContextStatus(single.baskets[0].mlContext), 'complete');
  // Strict ML allowlist verification: no leaked fields anywhere in mlContext or ml
  assert.deepEqual(Object.keys(single.baskets[0].mlContext).sort(), ['buyerId', 'buyerName', 'procId', 'procName', 'title']);
  assert.deepEqual(Object.keys(single.items[0].ml), ['description']);
  assert.equal(single.baskets[0].auditHeader.archiveDetail, 'Bienes - Combustibles');
  assert.equal(single.items[0].audit.classificationId, '15101505-001');
  assert.equal(single.items[0].audit.quantity, '1000');
  assert.equal(single.items[1].audit.quantity, '');
  assert.equal(single.items[0].sourceId, '001');

  // Multi-version release package sharing OCID -> must prompt & disallow 'all'
  const relPkg = {
    releases: [
      release,
      { ...release, id: 'rel-2', date: '2026-06-01T10:00:00-04:00' },
    ],
  };
  const prompt = parseOcdsJson(JSON.stringify(relPkg));
  assert.equal(prompt.ok, false);
  assert.equal(prompt.selectionRequired.kind, 'ocds_releases');
  assert.equal(prompt.selectionRequired.allowAll, false);
  assert.equal(prompt.selectionRequired.choices.length, 2);

  const rejectAll = parseOcdsJson(JSON.stringify(relPkg), { selectedReleaseIndex: 'all' });
  assert.equal(rejectAll.ok, false);
  assert.equal(rejectAll.error.code, 'OCDS_DUPLICATE_OCID_VERSIONS');

  const pickSecond = parseOcdsJson(JSON.stringify(relPkg), { selectedReleaseIndex: 1 });
  assert.equal(pickSecond.ok, true);
  assert.equal(pickSecond.baskets[0].auditHeader.releaseId, 'rel-2');

  // Record package with single compiledRelease parses cleanly without prompt
  const recPkg = { records: [{ ocid: release.ocid, compiledRelease: release }] };
  const parsedRec = parseOcdsJson(JSON.stringify(recPkg));
  assert.equal(parsedRec.ok, true);
  assert.equal(parsedRec.baskets.length, 1);
  assert.equal(parsedRec.items.length, 2);
});

test('CSV export builders protect formulas, preserve leading zeros, and round-trip cleanly', () => {
  const baskets = [{
    basketKey: 'paste:1',
    sourceLabel: '=SUM(A1)',
    sourceOrdinal: 1,
    auditHeader: { ocid: 'ocds-03ad3f-000123-1', releaseId: 'rel-1', archiveCode: '15000000', archiveDetail: '' },
    mixedAlert: { eligible: true, alert: true },
    audit: {
      status: 'available',
      archiveCode: '15000000',
      archiveRegime: 'modern',
      archivePosition: 'strict_majority',
      itemCount: 1,
      classifiedItemCount: 1,
      unknownItemCount: 0,
      mixed: 'homogeneous',
      segmentCounts: { '15000000': 1 },
      countWinners: ['15000000'],
      value: {
        eligible: true,
        ineligibleReasons: [],
        currency: 'PYG',
        totalsBySegment: { '15000000': '850000' },
        winners: ['15000000'],
        winnerSetChanged: false,
        positiveQuantityEligible: true,
        positiveQuantityWinnerSetChanged: false,
      },
      flags: {
        mixedConfirmed: false,
        classificationIncomplete: false,
        archiveAbsent: false,
        homogeneousDisagreement: false,
        mixedOutsideComodes: false,
        quantityMissing: false,
        valueEligible: true,
        positiveQuantityValueEligible: true,
        valueWinnersChange: false,
        positiveQuantityValueWinnersChange: false,
      },
    },
  }];
  const items = [{
    rowKey: 'paste:1#1',
    basketKey: 'paste:1',
    sourceOrdinal: 1,
    sourceId: '00042',
    description: '+cmd|calc',
    route: 'desc',
    contextStatus: 'none',
    status: 'suggestion',
    usable: true,
    alternatives: [{ code: '15000000', score: 0.95 }],
    modelVersion: 'item-desc-v1',
    policyId: 'q1-equal-tender',
  }];
  const decisions = new Map([['paste:1#1', { decision: 'other', note: '@note' }]]);
  const csv = buildItemExportCsv(baskets, items, decisions, { '15000000': 'Fuels' });
  assert.equal(csv.startsWith('\uFEFF'), true);
  const parsed = parseCsvRows(csv);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[1][1], "'=SUM(A1)");
  assert.equal(parsed[1][3], '00042');
  assert.equal(parsed[1][4], "'+cmd|calc");
  assert.equal(parsed[1][9], 'none_manual_review');
  assert.equal(parsed[1][11], "'@note");

  const auditCsv = buildAuditExportCsv(baskets, new Map([['paste:1', '=ok']]));
  const parsedAudit = parseCsvRows(auditCsv);
  assert.equal(parsedAudit.length, 2);
  assert.equal(parsedAudit[1][1], "'=SUM(A1)");
  assert.equal(parsedAudit[1][3], 'ocds-03ad3f-000123-1');
  assert.equal(parsedAudit[1][8], 'strict_majority');
  assert.equal(parsedAudit[1][23], "'=ok");
});

test('parseOcdsJson preserves exact lexical JSON decimal strings and marks precision unavailable when context.source is absent', () => {
  const rawJson = `{
    "ocid": "ocds-03ad3f-decimal-1",
    "id": "rel-dec-1",
    "tender": {
      "title": "Prueba decimal",
      "mainProcurementCategoryDetails": "Bienes - Combustibles Aditivos para combustibles, Lubricantes y Materiales Anticorrosivos",
      "items": [
        {
          "id": "1",
          "description": "Item A",
          "classification": { "scheme": "catalogoNivel5DNCP", "id": "15101505-001" },
          "quantity": 900719925474099312345.6789,
          "unit": { "value": { "amount": 1000000000000000000001.25, "currency": "PYG" } }
        },
        {
          "id": "2",
          "description": "Item B",
          "classification": { "scheme": "catalogoNivel5DNCP", "id": "15101505-002" },
          "quantity": "12.3450",
          "unit": { "value": { "amount": "500.00", "currency": "PYG" } }
        }
      ]
    }
  }`;

  const parsed = parseOcdsJson(rawJson);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.items[0].audit.quantity, '900719925474099312345.6789');
  assert.equal(parsed.items[0].audit.unitValue, '1000000000000000000001.25');
  assert.equal(parsed.items[1].audit.quantity, '12.3450');
  assert.equal(parsed.items[1].audit.unitValue, '500.00');

  const audited = auditCodedBasket(
    parsed.baskets[0].auditHeader,
    parsed.items.map(i => i.audit),
  );
  assert.equal(audited.value.eligible, true);
  assert.equal(audited.value.currency, 'PYG');
  assert.deepEqual(audited.value.winners, ['15000000']);

  // Simulate a runtime without JSON.parse reviver context.source
  const legacyJsonParse = (str, reviver) => JSON.parse(str, (k, v) => reviver(k, v, undefined));
  const legacyParsed = parseOcdsJson(rawJson, { _jsonParse: legacyJsonParse });
  assert.equal(legacyParsed.ok, true);
  assert.equal(legacyParsed.items[0].audit.quantity, PRECISION_UNAVAILABLE_MARKER);
  assert.equal(legacyParsed.items[0].audit.unitValue, PRECISION_UNAVAILABLE_MARKER);
  // String decimals remain intact even without context.source
  assert.equal(legacyParsed.items[1].audit.quantity, '12.3450');
  assert.equal(legacyParsed.items[1].audit.unitValue, '500.00');

  const legacyAudited = auditCodedBasket(
    legacyParsed.baskets[0].auditHeader,
    legacyParsed.items.map(i => i.audit),
  );
  assert.equal(legacyAudited.value.eligible, false);
  assert.ok(legacyAudited.value.ineligibleReasons.includes('quantity_invalid'));
  assert.ok(legacyAudited.value.ineligibleReasons.includes('unit_value_invalid'));
  assert.equal(legacyAudited.value.quantityMissingCount, 0);
});

test('parseOcdsJson preserves large numeric source IDs verbatim and rejects unsafe numeric IDs without context.source', () => {
  const rawJson = `{
    "ocid": "ocds-03ad3f-id-1",
    "id": 9007199254740993,
    "tender": {
      "title": "Prueba IDs numéricos",
      "items": [
        { "id": 9007199254740992, "description": "Item A" },
        { "id": 9007199254740993, "description": "Item B" },
        { "id": "  0007  ", "description": "Item C" }
      ]
    }
  }`;

  const parsed = parseOcdsJson(rawJson);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.baskets[0].auditHeader.releaseId, '9007199254740993');
  assert.equal(parsed.items[0].sourceId, '9007199254740992');
  assert.equal(parsed.items[1].sourceId, '9007199254740993');
  assert.equal(parsed.items[2].sourceId, '  0007  ');

  // CSV sourceId is also kept verbatim
  const csvParsed = parseItemCsv('item_id,description\n" 0042 ",Gasoil común\n');
  assert.equal(csvParsed.ok, true);
  assert.equal(csvParsed.items[0].sourceId, ' 0042 ');

  // Without context.source, unsafe numeric IDs (> MAX_SAFE_INTEGER) are explicitly rejected
  const legacyJsonParse = (str, reviver) => JSON.parse(str, (k, v) => reviver(k, v, undefined));
  const legacyRes = parseOcdsJson(rawJson, { _jsonParse: legacyJsonParse });
  assert.equal(legacyRes.ok, false);
  assert.equal(legacyRes.error.code, 'OCDS_UNSAFE_NUMERIC_ID');
});

test('CSV keep_first preserves party ID/name coherence, singleBasket does not merge blanks when tender_id exists, and OCDS preserves original release sourceOrdinal', () => {
  // 1) Coherent buyerId/buyerName under keep_first
  const csv = [
    'tender_id,title,buyer_id,buyer_name,proc_id,proc_name,description',
    'pac-1,Combustibles,B-1,,P-1,Proc Uno,Gasoil común',
    'pac-1,Combustibles,B-2,Buyer Dos,P-1,Proc Uno,Nafta súper',
  ].join('\n');
  const keepFirst = parseItemCsv(csv, { resolveConflicts: 'keep_first' });
  assert.equal(keepFirst.ok, true);
  assert.equal(keepFirst.baskets[0].mlContext.buyerId, 'B-1');
  assert.equal(keepFirst.baskets[0].mlContext.buyerName, '');
  assert.equal(classifyContextStatus(keepFirst.baskets[0].mlContext), 'partial_fallback');

  // 2) singleBasket only merges when there is no tender_id column
  const withBlankTenderId = [
    'tender_id,description',
    ',Gasoil común',
    ',Nafta súper',
  ].join('\n');
  const parsedBlank = parseItemCsv(withBlankTenderId, { singleBasket: true });
  assert.equal(parsedBlank.ok, true);
  assert.equal(parsedBlank.baskets.length, 2);

  // 3) Selecting entry 3 (index 2) of an OCDS package preserves sourceOrdinal = 3
  const pkg = JSON.stringify({
    releases: [
      { ocid: 'ocds-1', id: 'r1', tender: { title: 'Uno', items: [{ id: '1', description: 'A' }] } },
      { ocid: 'ocds-2', id: 'r2', tender: { title: 'Dos', items: [{ id: '1', description: 'B' }] } },
      { ocid: 'ocds-3', id: 'r3', tender: { title: 'Tres', items: [{ id: '1', description: 'C' }] } },
    ],
  });
  const third = parseOcdsJson(pkg, { selectedReleaseIndex: 2 });
  assert.equal(third.ok, true);
  assert.equal(third.baskets[0].sourceOrdinal, 3);

  // 4) Streaming CSV row limit aborts early without parsing remaining rows
  const hugeCsv = 'description\n' + 'Gasoil común\n'.repeat(20) + '"unclosed quote on row 22';
  const capped = parseItemCsv(hugeCsv, { maxItems: 5 });
  assert.equal(capped.ok, false);
  assert.equal(capped.error.code, 'TOO_MANY_ITEMS');
});
