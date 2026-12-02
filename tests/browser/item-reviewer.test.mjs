import assert from 'node:assert/strict';
import axe from 'axe-core';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { parseCsvRows } from '../../site/import-parser.mjs';

const url = process.env.DEMO_URL || 'http://127.0.0.1:8000/';
const chromiumPath = process.env.CHROMIUM_PATH || undefined;

async function injectAxe(page) {
  if (!(await page.evaluate(() => Boolean(window.axe)))) {
    await page.addScriptTag({ content: axe.source });
  }
}

async function assertAxeClean(page, label) {
  await injectAxe(page);
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document);
    return result.violations.map(({ id, impact, help, nodes }) => ({
      id,
      impact,
      help,
      targets: nodes.map((n) => n.target),
    }));
  });
  assert.deepEqual(violations, [], `axe violations in ${label}: ${JSON.stringify(violations)}`);
}

async function readDownloadText(download) {
  const path = await download.path();
  assert.ok(path, 'expected downloaded file path');
  return readFile(path, 'utf8');
}

test('title-only visit lazily defers all item, worker, manifest, and audit assets', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const requests = [];
  const writes = [];
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (req) => {
    requests.push(req.url());
    if (!['GET', 'HEAD'].includes(req.method())) writes.push(`${req.method()} ${req.url()}`);
  });

  await page.goto(url);
  await page.getByText(/Modelo disponible|Model available/).waitFor();
  await page.locator('#single-result .option').first().waitFor();

  const forbidden = [
    'item-ui.mjs',
    'import-parser.mjs',
    'item-inference.mjs',
    'mixed-detector.mjs',
    'coded-audit.mjs',
    'review-worker.mjs',
    'item-manifest.json',
    'known-parties.json',
    'item-desc.f16.bin.gz',
    'item-context.f16.bin.gz',
    'mixed-detector.json.gz',
  ];
  for (const name of forbidden) {
    assert.equal(
      requests.some((r) => r.includes(name)),
      false,
      `title-only visit unexpectedly requested ${name}`,
    );
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('items tab supports desc/partial/context routes, mixed cue, bilingual toggle, and safe CSV export', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const requests = [];
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (req) => requests.push(req.url()));

  await page.goto(url);
  await page.locator('#tab-items').click();
  await page.waitForFunction(() => document.querySelectorAll('#known-buyers-list option').length > 100);

  // 1) Multiline paste with blank lines & duplicates, no context -> desc route only
  await page.locator('#items-textarea').fill('\nGasoil común tipo III\n\nGasoil común tipo III\nNafta súper 95 octanos\n');
  await page.locator('#items-analyze').click();
  await page.locator('#items-results:not([hidden])').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#items-body tr').length === 3);

  const identities = await page.locator('#items-body .row-identity').allInnerTexts();
  assert.match(identities[0], /2/);
  assert.match(identities[1], /4/);
  assert.match(identities[2], /5/);
  assert.equal(requests.some((r) => r.includes('item-context.f16.bin.gz')), false);
  // Zero pre-selected decisions
  const initialValues = await page.locator('#items-body select').evaluateAll((els) => els.map((e) => e.value));
  assert.deepEqual(initialValues, ['', '', '']);

  // 2) Partial context (title only) with mixed items -> explicit partial-context fallback + mixed cue
  await page.locator('[data-item-example="mixed"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#items-body tr').length === 6);
  const summaryText = await page.locator('#items-baskets-summary').innerText();
  assert.match(summaryText, /Contexto parcial → modelo por descripción/);
  assert.match(summaryText, /Alerta de posible canasta mixta/);

  // Click a mixed-basket cue contributor button (filter.mixedSegment) and then clear it
  const mixedChip = page.locator('.mixed-alert-box [data-mixed-segment]').first();
  await mixedChip.click();
  await page.waitForFunction(() => document.querySelectorAll('#items-body tr').length < 6);
  await page.locator('.mixed-alert-box [data-clear-mixed-segment]').click();
  await page.waitForFunction(() => document.querySelectorAll('#items-body tr').length === 6);

  // Click a routed predicted segment chip to drill down and verify row count shrinks
  const chip = page.locator('.basket-card > .basket-segment-chips button').first();
  await chip.click();
  await page.waitForFunction(() => document.querySelectorAll('#items-body tr').length < 6);
  // Toggle chip off to restore all 6 rows
  await page.locator('.basket-card > .basket-segment-chips button[aria-pressed="true"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#items-body tr').length === 6);

  // Verify checking and unchecking "same as buyer" preserves manually entered procuring entity fields
  await page.locator('#items-proc-id').fill('MANUAL-PROC-99');
  await page.locator('#items-proc-name').fill('Entidad Convocante Manual');

  // 3) Complete context via known party + "same as buyer" -> context route
  const firstPartyOption = await page.locator('#known-buyers-list option').first().getAttribute('value');
  assert.ok(firstPartyOption);
  await page.locator('#items-buyer-search').fill(firstPartyOption);
  await page.locator('#items-same-proc').check();
  assert.equal(await page.locator('#items-proc-id').isDisabled(), true);
  assert.notEqual(await page.locator('#items-buyer-id').inputValue(), '');
  assert.equal(
    await page.locator('#items-proc-id').inputValue(),
    await page.locator('#items-buyer-id').inputValue(),
  );
  // Uncheck -> manual proc fields must be restored verbatim, then re-check for context run
  await page.locator('#items-same-proc').uncheck();
  assert.equal(await page.locator('#items-proc-id').isDisabled(), false);
  assert.equal(await page.locator('#items-proc-id').inputValue(), 'MANUAL-PROC-99');
  assert.equal(await page.locator('#items-proc-name').inputValue(), 'Entidad Convocante Manual');
  await page.locator('#items-same-proc').check();

  await page.locator('#items-analyze').click();
  await page.waitForFunction(() =>
    document.querySelector('#items-baskets-summary')?.innerText.includes('Modelo contextual'),
  );
  assert.equal(requests.some((r) => r.includes('item-context.f16.bin.gz')), true);

  // Record decisions on row 1 (top alt) and row 2 (other + formula-like note)
  const firstSelect = page.locator('#items-body tr').nth(0).locator('select');
  const firstAltCode = await firstSelect.locator('option').nth(1).getAttribute('value');
  assert.ok(firstAltCode && firstAltCode !== 'other');
  await firstSelect.selectOption(firstAltCode);

  const secondRow = page.locator('#items-body tr').nth(1);
  await secondRow.locator('select').selectOption('other');
  await secondRow.locator('.other-input').fill('=CHECK_ME');
  assert.match(await page.locator('#items-progress').innerText(), /2 de 6/);

  // Switch ES -> EN and confirm decisions & notes remain preserved
  await page.locator('#language-en').click();
  assert.match(await page.locator('#items-progress').innerText(), /2 of 6/);
  assert.equal(await page.locator('#items-body tr').nth(0).locator('select').inputValue(), firstAltCode);
  assert.equal(await page.locator('#items-body tr').nth(1).locator('select').inputValue(), 'other');
  assert.equal(await page.locator('#items-body tr').nth(1).locator('.other-input').inputValue(), '=CHECK_ME');

  // Export CSV and verify exact columns, formula escaping, decisions, and route
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#items-export-csv').click(),
  ]);
  const csvText = await readDownloadText(download);
  assert.equal(csvText.startsWith('\uFEFF'), true);
  const rows = parseCsvRows(csvText);
  assert.equal(rows.length, 7); // header + 6 items
  assert.equal(rows[1][5], 'context');
  assert.equal(rows[1][6], 'complete');
  assert.equal(rows[1][9], 'segment_selected');
  assert.equal(rows[1][10], firstAltCode);
  assert.equal(rows[2][9], 'none_manual_review');
  assert.equal(rows[2][11], "'=CHECK_ME");
  assert.equal(rows[3][9], 'pending');
  assert.deepEqual(errors, []);
});

test('CSV conflicts, OCDS multi-version selection, and invalid uploads preserve previous work', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto(url);
  await page.locator('#tab-items').click();
  await page.locator('#items-file').waitFor({ state: 'attached' });

  // 1) CSV metadata conflict prompt -> split_independent
  const conflictCsv = [
    'tender_id,title,item_id,description',
    'pac-100,Título Uno,001,Gasoil común',
    'pac-100,Título Dos,002,Tóner negro para impresora',
  ].join('\n');
  await page.locator('#items-file').setInputFiles({
    name: 'conflict.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(conflictCsv, 'utf8'),
  });
  await page.locator('#items-selection-box:not([hidden])').waitFor();
  await page.locator('#items-selection-box [data-selection-value="split_independent"]').click();
  await page.locator('#items-results:not([hidden])').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#items-baskets-summary .basket-card').length === 2);

  // 2) OCDS multi-release sharing OCID -> must NOT offer 'all', pick release index 1
  const dupOcidPkg = JSON.stringify({
    releases: [
      {
        ocid: 'ocds-dup-001',
        id: 'rel-v1',
        date: '2026-05-01T00:00:00Z',
        tender: { title: 'Versión 1', items: [{ id: '001', description: 'Gasoil común' }] },
      },
      {
        ocid: 'ocds-dup-001',
        id: 'rel-v2',
        date: '2026-05-15T00:00:00Z',
        tender: {
          title: 'Versión 2',
          items: [
            { id: '001', description: 'Computadora portátil notebook' },
            { id: '002', description: 'Impresora láser multifunción' },
          ],
        },
      },
    ],
  });
  await page.locator('#items-file').setInputFiles({
    name: 'dup-ocid.json',
    mimeType: 'application/json',
    buffer: Buffer.from(dupOcidPkg, 'utf8'),
  });
  await page.locator('#items-selection-box:not([hidden])').waitFor();
  assert.equal(await page.locator('#items-selection-box [data-selection-value="all"]').count(), 0);
  await page.locator('#items-selection-box [data-selection-value="1"]').click();
  await page.waitForFunction(() =>
    document.querySelector('#items-baskets-summary')?.innerText.includes('Versión 2'),
  );
  assert.equal(await page.locator('#items-body tr').count(), 2);

  // Record a decision, then upload malformed JSON -> previous review & decision MUST survive!
  await page.locator('#items-body tr').nth(0).locator('select').selectOption('other');
  await page.locator('#items-body tr').nth(0).locator('.other-input').fill('keep-this-note');

  await page.locator('#items-file').setInputFiles({
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{not valid json', 'utf8'),
  });
  await page.waitForFunction(() =>
    document.querySelector('#items-message')?.classList.contains('error'),
  );
  assert.match(await page.locator('#items-message').innerText(), /Se conserva la revisión anterior/);
  assert.equal(await page.locator('#items-body tr').count(), 2);
  assert.equal(await page.locator('#items-body tr').nth(0).locator('.other-input').inputValue(), 'keep-this-note');
  assert.deepEqual(errors, []);
});

test('coded audit tab runs deterministic rules with zero ML fetches and keeps item tab independent', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const requests = [];
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (req) => requests.push(req.url()));

  await page.goto(url);
  await page.locator('#tab-audit').click();
  await page.locator('#audit-sample-btn').click();
  await page.locator('#audit-results:not([hidden])').waitFor();

  // Zero ML assets or known-parties fetched!
  for (const mlAsset of [
    'item-desc.f16.bin.gz',
    'item-context.f16.bin.gz',
    'mixed-detector.json.gz',
    'known-parties.json',
    'item-manifest.json',
  ]) {
    assert.equal(
      requests.some((r) => r.includes(mlAsset)),
      false,
      `coded audit unexpectedly requested ${mlAsset}`,
    );
  }

  const auditText = await page.locator('#audit-results').innerText();
  assert.match(auditText, /56000000 · Muebles y mobiliario/);
  assert.match(auditText, /Encabezado fuera de las modas/);
  assert.match(auditText, /Cantidad faltante en ítems/);

  // Enter reviewer note and switch language to EN
  await page.locator('#audit-body .other-input').first().fill('=check-header');
  await page.locator('#language-en').click();
  assert.match(await page.locator('#audit-results').innerText(), /Mixed header outside modes/);
  assert.match(await page.locator('#audit-results').innerText(), /Furniture and furnishings/);
  assert.equal(await page.locator('#audit-body .other-input').first().inputValue(), '=check-header');

  // Export audit report CSV
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#audit-export-csv').click(),
  ]);
  const auditCsv = await readDownloadText(download);
  const rows = parseCsvRows(auditCsv);
  assert.equal(rows.length, 2);
  assert.equal(rows[1][3], 'ocds-sample-py-2026-001');
  assert.equal(rows[1][8], 'minority');
  assert.equal(rows[1][16], 'true'); // mixed_outside_comodes
  assert.equal(rows[1][18], 'true'); // quantity_missing
  assert.equal(rows[1][23], "'=check-header");

  // Upload homogeneous disagreement OCDS file
  const homoDisagree = JSON.stringify({
    ocid: 'ocds-homo-001',
    id: 'rel-homo',
    tender: {
      title: 'Prueba desacuerdo homogéneo',
      mainProcurementCategoryDetails: 'Bienes - Alimentos Bebidas y Tabaco',
      items: [
        { id: '1', description: 'Gasoil', classification: { scheme: 'catalogoNivel5DNCP', id: '15101505-001' }, quantity: 5, unit: { value: { amount: 8500, currency: 'PYG' } } },
        { id: '2', description: 'Nafta', classification: { scheme: 'catalogoNivel5DNCP', id: '15101506-001' }, quantity: 5, unit: { value: { amount: 8200, currency: 'PYG' } } },
      ],
    },
  });
  await page.locator('#audit-file').setInputFiles({
    name: 'homo-disagree.json',
    mimeType: 'application/json',
    buffer: Buffer.from(homoDisagree, 'utf8'),
  });
  await page.waitForFunction(() =>
    document.querySelector('#audit-results')?.innerText.includes('Homogeneous disagreement'),
  );
  assert.match(await page.locator('#audit-results').innerText(), /Header absent from items/);

  // Verify switching to #tab-items and then back to #tab-audit keeps both jobs independent
  await page.locator('#tab-items').click();
  await page.locator('[data-item-example="fuel"]').click();
  await page.locator('#items-results:not([hidden])').waitFor();
  await page.locator('#tab-audit').click();
  await page.locator('#audit-sample-btn').click();
  await page.waitForFunction(() =>
    document.querySelector('#audit-results')?.innerText.includes('ocds-sample-py-2026-001'),
  );
  // Go back to #tab-items and verify export STILL works (audit worker didn't clobber items worker!)
  await page.locator('#tab-items').click();
  const [itemsDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#items-export-csv').click(),
  ]);
  const itemsCsv = await readDownloadText(itemsDownload);
  assert.equal(parseCsvRows(itemsCsv).length, 5); // header + 4 fuel items

  // Paginate a 120-tender coded CSV in #tab-audit: 50 rows/page, notes survive paging, export includes all 120
  await page.locator('#tab-audit').click();
  const manyAuditLines = ['tender_id,archive_code,classification_id,classification_scheme'];
  for (let i = 1; i <= 120; i += 1) {
    manyAuditLines.push(`pac-${i},15000000,15101505-001,catalogoNivel5DNCP`);
  }
  await page.locator('#audit-file').setInputFiles({
    name: 'many-audit.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(manyAuditLines.join('\n'), 'utf8'),
  });
  await page.waitForFunction(() =>
    /120/.test(document.querySelector('#audit-summary-text')?.innerText || ''),
  );
  assert.equal(await page.locator('#audit-body tr').count(), 50);
  await page.locator('#audit-body .other-input').first().fill('audit-p1-note');
  await page.locator('#audit-next-page').click();
  assert.match(await page.locator('#audit-page-info').innerText(), /2 of 3|2 de 3/);
  await page.locator('#audit-prev-page').click();
  assert.equal(await page.locator('#audit-body .other-input').first().inputValue(), 'audit-p1-note');
  const [manyAuditDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#audit-export-csv').click(),
  ]);
  const manyAuditRows = parseCsvRows(await readDownloadText(manyAuditDownload));
  assert.equal(manyAuditRows.length, 121); // header + all 120 audited baskets
  assert.equal(manyAuditRows[1][23], 'audit-p1-note');
  assert.deepEqual(errors, []);
});

test('10,776-line synthetic basket paginates, filters, and preserves decisions across pages', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto(url);
  await page.locator('#tab-items').click();
  await page.locator('#items-single-basket').check();

  const templates = [
    'Gasoil común tipo III',
    'Computadora portátil notebook 16GB RAM',
    'Silla ergonómica giratoria para oficina',
    'Papel obra tamaño oficio 75g',
    'Aceite lubricante sintético 15W40',
  ];
  const lines = ['item_id,description'];
  for (let i = 1; i <= 10776; i += 1) {
    lines.push(`${String(i).padStart(5, '0')},${templates[i % templates.length]} lote ${i}`);
  }
  const csvBuffer = Buffer.from(lines.join('\n'), 'utf8');

  const start = Date.now();
  await page.locator('#items-file').setInputFiles({
    name: 'synthetic-10776.csv',
    mimeType: 'text/csv',
    buffer: csvBuffer,
  });
  await page.locator('#items-results:not([hidden])').waitFor({ timeout: 60_000 });
  const elapsedMs = Date.now() - start;

  // Verify paginated DOM stays bounded to 50 rows
  assert.equal(await page.locator('#items-body tr').count(), 50);
  assert.match(await page.locator('#items-page-info').innerText(), /1 de 216|1 of 216/);
  assert.match(await page.locator('#items-message').innerText(), /10[.,]776/);

  // Record a decision on page 1, navigate to page 2, navigate back to page 1 -> decision persists!
  await page.locator('#items-body tr').nth(0).locator('select').selectOption('other');
  await page.locator('#items-body tr').nth(0).locator('.other-input').fill('page1-saved');
  await page.locator('#items-next-page').click();
  await page.waitForFunction(() =>
    /2 de 216|2 of 216/.test(document.querySelector('#items-page-info')?.innerText || ''),
  );
  assert.match(await page.locator('#items-body tr').nth(0).locator('.row-identity').innerText(), /00051/);

  await page.locator('#items-prev-page').click();
  await page.waitForFunction(() =>
    /1 de 216|1 of 216/.test(document.querySelector('#items-page-info')?.innerText || ''),
  );
  assert.equal(await page.locator('#items-body tr').nth(0).locator('select').inputValue(), 'other');
  assert.equal(await page.locator('#items-body tr').nth(0).locator('.other-input').inputValue(), 'page1-saved');

  // Page size 200 & search filter
  await page.locator('#items-page-size').selectOption('200');
  await page.waitForFunction(() => document.querySelectorAll('#items-body tr').length === 200);
  await page.locator('#items-filter-search').fill('lote 10776');
  await page.waitForFunction(() => document.querySelectorAll('#items-body tr').length === 1);
  assert.match(await page.locator('#items-body tr').nth(0).innerText(), /10776/);

  assert.ok(elapsedMs < 60_000, `10,776-line basket took ${elapsedMs}ms`);
  assert.deepEqual(errors, []);
});

test('items and audit tabs pass axe-core and stay free of horizontal overflow at 390px', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto(url);
  await page.locator('#tab-items').click();
  await page.locator('[data-item-example="mixed"]').click();
  await page.locator('#items-results:not([hidden])').waitFor();
  await assertAxeClean(page, 'items-desktop');

  await page.locator('#tab-audit').click();
  await page.locator('#audit-sample-btn').click();
  await page.locator('#audit-results:not([hidden])').waitFor();
  await assertAxeClean(page, 'audit-desktop');

  // Mobile 390px overflow & axe check
  await page.setViewportSize({ width: 390, height: 844 });
  const auditOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(auditOverflow <= 1, `audit mobile overflow: ${auditOverflow}px`);
  await assertAxeClean(page, 'audit-mobile-390');

  await page.locator('#tab-items').click();
  const itemsOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(itemsOverflow <= 1, `items mobile overflow: ${itemsOverflow}px`);
  await assertAxeClean(page, 'items-mobile-390');
  assert.deepEqual(errors, []);
});
