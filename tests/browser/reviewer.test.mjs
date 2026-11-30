import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';

const url = process.env.DEMO_URL || 'http://127.0.0.1:8000/';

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
  await firstOption.waitFor({ state: 'attached' });
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await spanish.getAttribute('aria-pressed'), 'true');
  assert.match(await page.locator('#model-status').innerText(), /Modelo disponible/);
  assert.match(await titleInput.inputValue(), /Adquisición de combustibles/);
  assert.equal(await singleResult.locator('input:checked').count(), 0);
  assert.match(await singleResult.innerText(), /15000000/);
  assert.match(await singleResult.innerText(), /Combustibles Aditivos para combustibles/);
  assert.match(await singleResult.innerText(), /Ninguna de estas/);
  await firstOption.check();

  await english.click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await english.getAttribute('aria-pressed'), 'true');
  assert.match(await page.locator('#model-status').innerText(), /Model available/);
  assert.match(await titleInput.inputValue(), /Purchase of fuel/);
  assert.match(await singleResult.innerText(), /Fuels, fuel additives, lubricants/);
  assert.equal(await firstOption.isChecked(), true);

  await page.locator('#custom-title').click();
  const customTitle = 'Construcción de un nuevo hospital';
  await titleInput.fill(customTitle);
  assert.equal(await singleResult.locator('input:checked').count(), 0);
  await page.locator('#analyze').click();
  const otherOption = singleResult.locator('input[value=other]');
  const singleNote = page.locator('#single-other-text');
  await otherOption.check();
  await singleNote.fill('Consultar el pliego.');
  await spanish.click();
  assert.equal(await otherOption.isChecked(), true);
  assert.equal(await singleNote.inputValue(), 'Consultar el pliego.');
  assert.equal(await titleInput.inputValue(), customTitle);
  assert.match(await singleResult.innerText(), /Revisión manual/);

  await english.click();
  await page.locator('#tab-batch').click();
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
  assert.match(csv, /"title","model_status","alternative_codes","decision","category_code","category_or_note","model_version"/);
  assert.match(csv, /"category_selected","15000000","Fuels, fuel additives, lubricants and anti-corrosion materials"/);
  assert.match(csv, /"none_manual_review","","Confirm the tender documents\."/);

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
  assert.equal(await readFile(await spanishDownload.path(), 'utf8'), csv);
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
  assert.equal(await titleInput.inputValue(), 'Purchase of mineral water');
  assert.equal(await firstOption.inputValue(), '50000000');
  await spanish.click();
  assert.match(await page.getByRole('region', { name: '¿Qué es compras-py?' }).innerText(), /8\.734 licitaciones/);
  assert.equal(await titleInput.inputValue(), 'ADQUISICION DE AGUA MINERAL');
  assert.equal(await firstOption.inputValue(), '50000000');
  await english.click();
  await page.getByRole('button', { name: /Fuel and lubricants/ }).click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await page.reload();
  await firstOption.waitFor({ state: 'attached' });
  assert.equal(await english.getAttribute('aria-pressed'), 'true');
  assert.match(await titleInput.inputValue(), /Purchase of fuel/);
  await spanish.click();
  await page.reload();
  await firstOption.waitFor({ state: 'attached' });
  assert.equal(await spanish.getAttribute('aria-pressed'), 'true');
  assert.match(await titleInput.inputValue(), /Adquisición de combustibles/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
});
