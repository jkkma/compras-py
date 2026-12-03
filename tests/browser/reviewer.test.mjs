import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { loadModel } from '../../site/inference.mjs';

const url = process.env.DEMO_URL || 'http://127.0.0.1:8000/';

test('CPM2 rejects invalid IDFs, non-finite half coefficients and trailing bytes', async (t) => {
  const artifact = new URL('../../site/assets/model.f16.bin.gz', import.meta.url);
  const bytes = gunzipSync(await readFile(artifact));
  assert.equal(bytes.toString('ascii', 0, 4), 'CPM2');
  const metadataEnd = 8 + bytes.readUInt32LE(4);
  const idfStart = 8 * Math.ceil(metadataEnd / 8);
  let response;
  t.mock.method(globalThis, 'fetch', async () => new Response(response));

  response = Buffer.from(bytes);
  response.writeDoubleLE(0, idfStart);
  await assert.rejects(loadModel(), /invalid numeric value/);

  response = Buffer.from(bytes);
  response.writeUInt16LE(0x7c00, response.length - 2); // binary16 positive infinity
  await assert.rejects(loadModel(), /invalid numeric value/);

  response = Buffer.concat([bytes, Buffer.alloc(1)]);
  await assert.rejects(loadModel(), /unexpected data/);
});

test('review in Spanish and English, preserve decisions and export a batch', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  const writes = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (!['GET', 'HEAD'].includes(request.method())) writes.push(request.url());
  });
  await page.goto(url);
  const spanish = page.locator('#language-es');
  const english = page.locator('#language-en');
  const titleInput = page.locator('#title-input');
  const singleResult = page.locator('#single-result');
  const firstOption = page.locator('#single-result input[type=radio]').first();
  await page.getByText('Modelo disponible', { exact: true }).waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await spanish.getAttribute('aria-pressed'), 'true');
  assert.equal(await titleInput.inputValue(), '');
  assert.equal(await titleInput.isEditable(), true);
  const fuelTitle = 'Adquisición de combustibles y lubricantes para vehículos';
  await page.locator('.more-examples summary').click();
  await page.locator(`[data-example="${fuelTitle}"]`).click();
  assert.equal(await titleInput.inputValue(), fuelTitle);
  assert.equal(await singleResult.locator('input:checked').count(), 0);
  assert.match(await singleResult.innerText(), /15000000/);
  assert.match(await singleResult.innerText(), /Combustibles Aditivos para combustibles/);
  assert.match(await singleResult.innerText(), /Ninguna de estas/);
  await firstOption.check();

  await english.click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await english.getAttribute('aria-pressed'), 'true');
  assert.match(await page.locator('#model-status').innerText(), /Model available/);
  assert.equal(await titleInput.inputValue(), fuelTitle);
  assert.match(await page.locator('#input-mode-note').innerText(), /English translation: Purchase of fuel/);
  assert.match(await singleResult.innerText(), /Fuels, fuel additives, lubricants/);
  assert.equal(await firstOption.isChecked(), true);
  const selectedCard = singleResult.locator('.option[data-category-code]').first();
  assert.equal(await selectedCard.locator('.category-name').innerText(), 'Fuels, fuel additives, lubricants and anti-corrosion materials');
  assert.equal(await selectedCard.locator('.category-code').innerText(), 'DNCP code 15000000');
  assert.equal(await page.locator('#single-copy').isVisible(), true);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('#single-copy').click();
  await page.getByText('Code and category copied.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Fuels, fuel additives, lubricants and anti-corrosion materials · 15000000');

  const customTitle = 'Construcción de pabellón hospitalario';
  await titleInput.fill(customTitle);
  assert.equal(await page.locator('#input-mode-note').isVisible(), false);
  assert.equal(await singleResult.locator('input:checked').count(), 0);
  await page.locator('#analyze').click();
  assert.match(await singleResult.locator('h3').innerText(), /may fall outside the 9 categories/);
  const disclosure = singleResult.locator('details');
  assert.equal(await disclosure.evaluate(node => node.open), false);
  assert.equal(await firstOption.isVisible(), false);
  assert.equal(await page.locator('#single-copy').isVisible(), false);
  const otherOption = singleResult.locator('input[value=other]');
  const singleNote = page.locator('#single-other-text');
  await otherOption.check();
  await singleNote.fill('Consultar el pliego.');
  await page.locator('#analyze').click();
  assert.equal(await otherOption.isChecked(), true);
  assert.equal(await singleNote.inputValue(), 'Consultar el pliego.');
  await disclosure.locator('summary').click();
  await singleResult.locator('input[type=radio]').first().check();
  await page.locator('#analyze').click();
  assert.equal(await singleNote.inputValue(), 'Consultar el pliego.');
  await otherOption.check();
  await spanish.click();
  assert.equal(await otherOption.isChecked(), true);
  assert.equal(await singleNote.inputValue(), 'Consultar el pliego.');
  assert.equal(await titleInput.inputValue(), customTitle);
  assert.match(await singleResult.innerText(), /Revisión manual/);
  assert.equal(await disclosure.evaluate(node => node.open), true);
  assert.doesNotMatch(await singleResult.innerText(), /PRIMERA ALTERNATIVA/);

  await english.click();
  await page.locator('#title-mode-batch').click();
  const upload = page.locator('#csv-file');
  await upload.setInputFiles({
    name: 'example.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title,id\r\n"Adquisición de combustibles, aceites y lubricantes",1\r\nConstrucción de pabellón hospitalario,2\r\n'),
  });
  const decisions = page.locator('#batch-body select');
  await decisions.nth(1).waitFor();
  assert.equal(await decisions.first().inputValue(), '');
  await decisions.first().selectOption('15000000');
  await decisions.nth(1).selectOption('other');
  const batchNote = page.locator('#batch-body input').nth(1);
  await batchNote.fill('Confirm the tender documents.');

  await spanish.click();
  assert.equal(await decisions.first().inputValue(), '15000000');
  assert.equal(await decisions.nth(1).inputValue(), 'other');
  assert.equal(await batchNote.inputValue(), 'Confirm the tender documents.');
  assert.match(await page.locator('#batch-body').innerText(), /Combustibles Aditivos para combustibles/);

  await english.click();
  assert.match(await page.locator('#batch-body').innerText(), /Fuels, fuel additives, lubricants/);
  assert.equal(await decisions.first().inputValue(), '15000000');
  assert.equal(await decisions.nth(1).inputValue(), 'other');
  assert.equal(await batchNote.inputValue(), 'Confirm the tender documents.');

  const downloadEvent = page.waitForEvent('download');
  await page.locator('#export-csv').click();
  const download = await downloadEvent;
  const csv = await readFile(await download.path(), 'utf8');
  assert.match(csv, /"title","model_status","alternative_codes","decision","category_code","category_or_note","model_version","source_row","source_id"/);
  assert.match(csv, /"category_selected","15000000","Fuels, fuel additives, lubricants and anti-corrosion materials"/);
  assert.match(csv, /"none_manual_review","","Confirm the tender documents\."/);
  assert.match(csv, /"2","1"\r?\n/);
  assert.match(csv, /"3","2"\r?\n/);
  assert.match(await page.locator('#batch-body').innerText(), /Source row 2 · ID 1/);

  await upload.setInputFiles({
    name: 'without-title.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('otra\nTexto\n'),
  });
  await page.waitForFunction(() => document.querySelector('#batch-message').classList.contains('error'));
  assert.match(await page.locator('#batch-message').innerText(), /previous review has been preserved/);
  assert.equal(await decisions.first().inputValue(), '15000000');
  assert.equal(await page.locator('#batch-results').isVisible(), true);

  await spanish.click();
  assert.match(await page.locator('#batch-message').innerText(), /Se conserva la revisión anterior/);
  assert.equal(await decisions.first().inputValue(), '15000000');
  assert.equal(await batchNote.inputValue(), 'Confirm the tender documents.');
  const spanishDownloadEvent = page.waitForEvent('download');
  await page.locator('#export-csv').click();
  const spanishDownload = await spanishDownloadEvent;
  const spanishCsv = await readFile(await spanishDownload.path(), 'utf8');
  assert.match(spanishCsv, /"category_selected","15000000","Combustibles Aditivos para combustibles/);
  assert.match(spanishCsv, /"none_manual_review","","Confirm the tender documents\."/);
  await english.click();

  await upload.setInputFiles({
    name: 'legacy.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('titulo\nCompra de combustibles\n'),
  });
  await page.locator('#batch-body').getByText('Compra de combustibles', { exact: true }).waitFor();
  assert.equal(await decisions.count(), 1);
  assert.equal(await decisions.first().inputValue(), '');

  await page.setViewportSize({ width: 390, height: 844 });
  const about = page.getByRole('region', { name: 'What is compras-py?' });
  assert.match(await about.innerText(), /8,734 tenders/);
  await about.getByRole('link', { name: 'Try this title in the reviewer' }).click();
  assert.equal(await page.locator('#tab-single').getAttribute('aria-selected'), 'true');
  assert.equal(await titleInput.inputValue(), 'ADQUISICION DE AGUA MINERAL');
  assert.match(await page.locator('#input-mode-note').innerText(), /English translation: Purchase of mineral water/);
  assert.equal(await firstOption.inputValue(), '50000000');
  await spanish.click();
  assert.match(await page.getByRole('region', { name: '¿Qué es compras-py?' }).innerText(), /8\.734 licitaciones/);
  assert.equal(await titleInput.inputValue(), 'ADQUISICION DE AGUA MINERAL');
  assert.equal(await firstOption.inputValue(), '50000000');
  await english.click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await page.reload();
  await page.getByText('Model available', { exact: true }).waitFor();
  assert.equal(await english.getAttribute('aria-pressed'), 'true');
  assert.equal(await titleInput.inputValue(), '');
  await spanish.click();
  await page.reload();
  await page.getByText('Modelo disponible', { exact: true }).waitFor();
  assert.equal(await spanish.getAttribute('aria-pressed'), 'true');
  assert.equal(await titleInput.inputValue(), '');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
});

test('the mobile title example waits for the model and out-of-scope results hand off safely', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  let releaseModel;
  const gate = new Promise(resolve => { releaseModel = resolve; });
  await page.route('**/assets/model.f16.bin.gz', async route => {
    await gate;
    await route.continue();
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const titleInput = page.locator('#title-input');
  const water = page.locator('button[data-example="ADQUISICION DE AGUA MINERAL"]');
  const tabs = page.getByRole('tab');
  assert.deepEqual(await tabs.allTextContents(), ['Por título', 'Por ítems', 'Verificar códigos']);
  assert.equal(await titleInput.isEditable(), true);
  for (const control of [titleInput, water, page.locator('#analyze'), ...await tabs.all()]) {
    const bounds = await control.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390
      && bounds.y >= 0 && bounds.y + bounds.height <= 844, `${await control.getAttribute('id') || 'example'} should fit in the first screen`);
  }
  await water.click();
  assert.equal(await titleInput.inputValue(), 'ADQUISICION DE AGUA MINERAL');
  assert.equal(await page.locator('#single-result .option[data-category-code]').count(), 0);
  releaseModel();
  const result = page.locator('#single-result');
  await result.locator('[data-category-code="50000000"]').waitFor();
  assert.equal(await result.locator('input:checked').count(), 0);

  const hospital = 'Construcción de pabellón hospitalario';
  await titleInput.fill(hospital);
  await page.locator('#analyze').click();
  assert.match(await result.locator('h3').innerText(), /podría quedar fuera de las 9 categorías/);
  await result.locator('.item-handoff').click();
  const itemsText = page.locator('#items-textarea');
  const contextTitle = page.locator('#items-context-title');
  assert.equal(await page.locator('#tab-items').getAttribute('aria-selected'), 'true');
  assert.equal(await itemsText.evaluate(node => node === document.activeElement), true);
  assert.equal(await itemsText.inputValue(), '');
  assert.equal(await contextTitle.inputValue(), hospital);
  assert.match(await page.locator('#items-handoff-note').innerText(), /Agregamos este título/);
  await itemsText.fill('Hormigón armado');
  await page.locator('#items-context-details summary').click();
  await contextTitle.fill('Título de otro llamado');
  await page.locator('#tab-single').click();
  await result.locator('.item-handoff').click();
  assert.equal(await itemsText.inputValue(), 'Hormigón armado');
  assert.equal(await contextTitle.inputValue(), 'Título de otro llamado');
  assert.match(await page.locator('#items-handoff-note').innerText(), /Revisalos antes de trabajar con otro llamado/);
  await itemsText.clear();
  await contextTitle.clear();
  await page.locator('#items-buyer-name').fill('Comprador de otra convocatoria');
  await page.locator('#tab-single').click();
  await result.locator('.item-handoff').click();
  assert.equal(await contextTitle.inputValue(), '');
  assert.match(await page.locator('#items-handoff-note').innerText(), /Revisalos antes de trabajar con otro llamado/);
});

test('the latest CSV selection is reviewed after a delayed model loads', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  let releaseModel;
  let modelRequested;
  const gate = new Promise(resolve => { releaseModel = resolve; });
  const requested = new Promise(resolve => { modelRequested = resolve; });
  await page.route('**/assets/model.f16.bin.gz', async route => {
    modelRequested();
    await gate;
    await route.continue();
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await requested;
  assert.match(await page.locator('#model-status').innerText(), /Cargando modelo/);
  assert.equal(await page.locator('#analyze').isDisabled(), true);
  await page.locator('#title-mode-batch').click();
  const upload = page.locator('#csv-file');
  await upload.setInputFiles({
    name: 'first.csv', mimeType: 'text/csv',
    buffer: Buffer.from('title,id\r\nOLDER-QUEUED-TITLE,old\r\n'),
  });
  assert.match(await page.locator('#batch-message').innerText(), /en espera/);
  await upload.setInputFiles({
    name: 'latest.csv', mimeType: 'text/csv',
    buffer: Buffer.from('title,id\r\nLATEST-QUEUED-ONE,new-1\r\nLATEST-QUEUED-TWO,new-2\r\n'),
  });
  assert.equal(await page.locator('#batch-body tr').count(), 0);
  await page.locator('#language-en').click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.match(await page.locator('#model-status').innerText(), /Loading model/);
  assert.match(await page.locator('#batch-message').innerText(), /queued/i);
  releaseModel();
  await page.getByText('Model available', { exact: true }).waitFor();
  assert.equal(await page.locator('#language-en').getAttribute('aria-pressed'), 'true');
  await page.waitForFunction(() => document.querySelectorAll('#batch-body tr').length === 2
    && document.querySelector('#batch-body').innerText.includes('LATEST-QUEUED-ONE'));
  assert.equal(await page.locator('#batch-body tr').count(), 2);
  assert.match(await page.locator('#batch-body').innerText(), /LATEST-QUEUED-TWO/);
  assert.doesNotMatch(await page.locator('#batch-body').innerText(), /OLDER-QUEUED-TITLE/);
  assert.match(await page.locator('#batch-body').innerText(), /ID new-1/);
  assert.match(await page.locator('#batch-body').innerText(), /ID new-2/);
});

test('CSV identity, strict UTF-8, and keyboard focus', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url);
  await page.getByText('Modelo disponible', { exact: true }).waitFor();
  await page.locator('#title-mode-batch').focus();
  await page.locator('#title-mode-batch').press('Enter');
  await page.locator('#title-mode-batch').press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'csv-file');
  assert.notEqual(await page.locator('label[for="csv-file"]').evaluate(node => getComputedStyle(node).outlineStyle), 'none');

  const upload = page.locator('#csv-file');
  await upload.setInputFiles({
    name: 'duplicates.csv', mimeType: 'text/csv',
    buffer: Buffer.from('id,title,unused\r\n001,"Combustibles\ny lubricantes",one\r\n002,"Combustibles\ny lubricantes",two\r\n'),
  });
  const rows = page.locator('#batch-body tr');
  await rows.nth(1).waitFor();
  assert.match(await rows.nth(0).innerText(), /Fila de origen 2 · ID 001/);
  assert.match(await rows.nth(1).innerText(), /Fila de origen 3 · ID 002/);
  assert.equal(await rows.nth(0).locator('select').getAttribute('aria-label'), 'Decisión para la fila 2');
  assert.equal(await rows.nth(1).locator('input').getAttribute('aria-label'), 'Otra categoría o nota para la fila 3');
  await rows.nth(0).locator('select').selectOption('other');
  const downloadEvent = page.waitForEvent('download');
  await page.locator('#export-csv').click();
  const csv = await readFile(await (await downloadEvent).path(), 'utf8');
  assert.match(csv, /"2","001"\r?\n/);
  assert.match(csv, /"3","002"\r?\n/);
  assert.doesNotMatch(csv, /"unused"/);

  await upload.setInputFiles({ name: 'valid.csv', mimeType: 'text/csv', buffer: Buffer.from('ti\u0301tulo\nPrueba \uFFFD\n') });
  await page.getByText('Prueba \uFFFD', { exact: true }).waitFor();
  assert.match(await rows.first().innerText(), /Fila de origen 2/);
  const noIdDownload = page.waitForEvent('download');
  await page.locator('#export-csv').click();
  assert.match(await readFile(await (await noIdDownload).path(), 'utf8'), /"2",""\r?\n/);
  await upload.setInputFiles({ name: 'invalid.csv', mimeType: 'text/csv', buffer: Buffer.from([0x74, 0x69, 0x74, 0x6c, 0x65, 0x0a, 0xc3, 0x28]) });
  await page.waitForFunction(() => document.querySelector('#batch-message').classList.contains('error'));
  assert.match(await page.locator('#batch-message').innerText(), /Guardá el archivo con codificación UTF-8/);
  assert.match(await rows.first().innerText(), /Prueba \uFFFD/);
});
