import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { chromium } from 'playwright';

const url = process.env.DEMO_URL || 'http://127.0.0.1:8000/';
const chromiumPath = process.env.CHROMIUM_PATH || undefined;
const indexUrl = new URL('../fixtures/notice-index.json', import.meta.url);
const noticeIndex = JSON.parse(await readFile(indexUrl, 'utf8'));
const notices = noticeIndex.notices;
const modelUrl = new URL('../../data/model.json.gz', import.meta.url);
const model = JSON.parse(gunzipSync(await readFile(modelUrl)).toString('utf8'));
const supportedCodes = model.categories.map((category) => category.code);
const officialUrl = /^https:\/\/www\.contrataciones\.gov\.py\/licitaciones\/convocatoria\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\.html$/i;

function noticeFor(categoryCode, href) {
  return notices.find((notice) => notice.category_id === categoryCode && notice.url === href);
}

async function verifyLinks(options, language, expectedRelation) {
  const captions = {
    es: { related: 'Convocatoria relacionada de la DNCP', example: 'Ejemplo de convocatoria de la DNCP' },
    en: { related: 'Related DNCP tender', example: 'Example DNCP tender' },
  };
  const count = await options.count();
  assert.equal(count, 3, 'the sample should show three ranked category options');
  const codes = [];
  for (let index = 0; index < count; index += 1) {
    const option = options.nth(index);
    const code = await option.getAttribute('data-category-code');
    codes.push(code);
    const links = option.locator('.tender-source a');
    assert.equal(await links.count(), 1, `category ${code} should have one reference link`);
    const link = links.first();
    const href = await link.getAttribute('href');
    assert.match(href, officialUrl, `category ${code} should link to an official DNCP HTTPS record`);
    const record = noticeFor(code, href);
    assert.ok(record, `category ${code} URL should match its indexed source record`);
    const linkText = await link.innerText();
    assert.ok(linkText.includes(record.title), `category ${code} link should retain the original Spanish tender title`);
    assert.equal(await link.locator('[lang="es"]').count(), 1, `category ${code} source title should retain its Spanish language marking`);
    assert.equal(await link.locator('[lang="es"]').innerText(), record.title, `category ${code} source title should stay untranslated in ${language}`);
    assert.equal(await link.getAttribute('target'), '_blank');
    const rel = (await link.getAttribute('rel')).split(/\s+/);
    assert.ok(rel.includes('noopener'));
    assert.ok(rel.includes('noreferrer'));
    const sourceText = await option.locator('.tender-source').innerText();
    assert.ok(sourceText.includes(captions[language][expectedRelation]), `category ${code} should show a ${expectedRelation} caption in ${language}`);
    assert.ok(sourceText.includes(`ID ${record.id}`));
    if (expectedRelation === 'example') {
      assert.ok(!notices.some((notice) => notice.category_id === code && notice.published_on > record.published_on),
        `category ${code} should link to its newest example`);
    }
  }
  assert.equal(new Set(codes).size, 3, 'the three options should link to three distinct category records');
  return codes;
}

async function openMockDestination(page, link, expectedHref, activateWithKeyboard = false) {
  const popupPromise = page.waitForEvent('popup');
  if (activateWithKeyboard) {
    await link.focus();
    await link.press('Enter');
  } else {
    await link.click();
  }
  const popup = await popupPromise;
  await popup.waitForLoadState('load');
  assert.equal(popup.url(), expectedHref);
  assert.equal(await popup.title(), 'Mock official DNCP record');
  await popup.close();
}

test('notice fixture covers the supported categories with DNCP links', () => {
  assert.equal(noticeIndex.schema_version, 1);
  assert.ok(Array.isArray(notices) && notices.length > 0);
  assert.equal(supportedCodes.length, 9, 'the shipped model should support exactly nine category codes');
  const ids = new Set();
  const categoryCounts = new Map();
  for (const notice of notices) {
    assert.equal(typeof notice.id, 'string');
    assert.match(notice.id, /^\d+$/);
    assert.ok(!ids.has(notice.id), `duplicate public tender ID ${notice.id}`);
    ids.add(notice.id);
    assert.match(notice.category_id, /^\d{8}$/);
    categoryCounts.set(notice.category_id, (categoryCounts.get(notice.category_id) ?? 0) + 1);
    assert.ok(notice.title.trim().length > 0, `notice ${notice.id} needs its original title`);
    assert.match(notice.url, officialUrl, `notice ${notice.id} must link to its canonical official page`);
    assert.match(notice.published_on, /^\d{4}-\d{2}-\d{2}$/);
  }
  assert.deepEqual(
    [...categoryCounts].sort(([left], [right]) => left.localeCompare(right)),
    [...supportedCodes].sort().map((code) => [code, 2]),
    'the index should contain two synthetic notices for each supported model category',
  );
});

test('single and batch option links work in both languages without changing review decisions', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/assets/tender-notices.json', route => route.fulfill({ json: noticeIndex }));
  const networkWrites = [];
  const mockedDestinations = [];
  context.on('request', (request) => {
    if (!['GET', 'HEAD'].includes(request.method())) networkWrites.push(`${request.method()} ${request.url()}`);
  });
  await context.route('https://www.contrataciones.gov.py/**', async (route) => {
    mockedDestinations.push({ url: route.request().url(), method: route.request().method() });
    await route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><title>Mock official DNCP record</title><h1>Mocked destination</h1>',
    });
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(url);
  await page.getByText('Modelo disponible', { exact: true }).waitFor();
  const [indexResponse] = await Promise.all([
    page.waitForResponse('**/assets/tender-notices.json'),
    (async () => {
      await page.locator('#title-input').fill('Adquisición de combustibles y lubricantes para vehículos');
      await page.locator('#analyze').click();
    })(),
  ]);
  assert.equal(indexResponse.status(), 200);
  assert.deepEqual(await indexResponse.json(), noticeIndex, 'the test server should serve the fixture index');
  await page.locator('#single-result .option[data-category-code]').first().waitFor();
  await page.waitForFunction(() => {
    const options = [...document.querySelectorAll('#single-result .option[data-category-code]')];
    return options.length === 3 && options.every((option) => option.querySelector('.tender-source a'));
  });

  const spanish = page.locator('#language-es');
  const english = page.locator('#language-en');
  const singleOptions = page.locator('#single-result .option[data-category-code]');
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  const codes = await verifyLinks(singleOptions, 'es', 'related');
  const selectedCode = codes[1];
  await page.locator(`#single-result input[type=radio][value="${selectedCode}"]`).check();
  const selectedRadio = page.locator(`#single-result input[type=radio][value="${selectedCode}"]`);
  const spanishLink = singleOptions.first().locator('.tender-source a');
  const spanishHref = await spanishLink.getAttribute('href');
  await openMockDestination(page, spanishLink, spanishHref);
  assert.equal(await selectedRadio.isChecked(), true, 'opening a link should not change the selected category');

  await english.click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await verifyLinks(singleOptions, 'en', 'related');
  const englishLink = singleOptions.nth(2).locator('.tender-source a');
  const englishHref = await englishLink.getAttribute('href');
  await openMockDestination(page, englishLink, englishHref, true);
  assert.equal(await selectedRadio.isChecked(), true, 'keyboard opening should preserve the selected category');

  await page.locator('#title-mode-batch').click();
  await page.locator('#csv-file').setInputFiles({
    name: 'tender-links.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title,id\r\n"Adquisición de combustibles y lubricantes para vehículos",1\r\n'),
  });
  const batchOptions = page.locator('#batch-body .batch-alternative[data-category-code]');
  await batchOptions.first().waitFor();
  await page.waitForFunction(() => {
    const alternatives = [...document.querySelectorAll('#batch-body .batch-alternative[data-category-code]')];
    return alternatives.length === 3 && alternatives.every((alternative) => alternative.querySelector('.tender-source a'));
  });
  await verifyLinks(batchOptions, 'en', 'related');
  const batchDecision = page.locator('#batch-body select').first();
  await batchDecision.selectOption(codes[0]);
  const batchLink = batchOptions.nth(1).locator('.tender-source a');
  const batchHref = await batchLink.getAttribute('href');
  await openMockDestination(page, batchLink, batchHref);
  assert.equal(await batchDecision.inputValue(), codes[0], 'opening a batch link should not change the row decision');

  await spanish.click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  await verifyLinks(batchOptions, 'es', 'related');
  assert.equal(await batchDecision.inputValue(), codes[0]);

  await page.locator('#title-mode-single').click();
  // Nanocelulosa has no matching terms in the fixture notice index.
  await page.locator('#title-input').fill('Suministro de nanocelulosa');
  await page.locator('#analyze').click();
  const disclosure = page.locator('#single-result details');
  if (await disclosure.count()) await disclosure.locator('summary').click();
  await page.waitForFunction(() => {
    const options = [...document.querySelectorAll('#single-result .option[data-category-code]')];
    return options.length === 3 && options.every((option) => option.querySelector('.tender-source a'));
  });
  await verifyLinks(singleOptions, 'es', 'example');
  await english.click();
  await verifyLinks(singleOptions, 'en', 'example');

  assert.deepEqual(networkWrites, [], 'the page should make no network write requests');
  assert.ok(mockedDestinations.length >= 3, 'all link activations should have been intercepted before reaching DNCP');
  assert.ok(mockedDestinations.every((request) => request.method === 'GET'));
  assert.deepEqual(pageErrors, []);
  await context.close();
});

test('review remains available when the tender index cannot be loaded', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const networkWrites = [];
  context.on('request', (request) => {
    if (!['GET', 'HEAD'].includes(request.method())) networkWrites.push(`${request.method()} ${request.url()}`);
  });
  await context.route('**/assets/tender-notices.json', (route) => route.fulfill({ status: 404, body: 'missing source index' }));
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(url);
  await page.getByText('Modelo disponible', { exact: true }).waitFor();
  await page.locator('#title-input').fill('Adquisición de combustibles y lubricantes para vehículos');
  await page.locator('#analyze').click();
  const options = page.locator('#single-result .option[data-category-code]');
  await options.first().waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('#single-result .tender-source')]
    .every((source) => source.textContent.includes('No hay una convocatoria de referencia de la DNCP.')));
  assert.equal(await page.locator('#single-result .tender-source a').count(), 0);
  await options.first().locator('input[type=radio]').check();
  assert.equal(await options.first().locator('input[type=radio]').isChecked(), true);

  await page.locator('#language-en').click();
  assert.match(await options.first().locator('.tender-source').innerText(), /No DNCP reference tender available\./);
  assert.equal(await options.first().locator('input[type=radio]').isChecked(), true);

  await page.locator('#title-mode-batch').click();
  await page.locator('#csv-file').setInputFiles({
    name: 'without-source.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title\r\nAdquisición de combustibles y lubricantes para vehículos\r\n'),
  });
  const batchOptions = page.locator('#batch-body .batch-alternative[data-category-code]');
  await batchOptions.first().waitFor();
  assert.equal(await page.locator('#batch-body .tender-source a').count(), 0);
  assert.equal(await page.locator('#batch-body select').first().inputValue(), '');
  await page.locator('#batch-body select').first().selectOption(await batchOptions.first().getAttribute('data-category-code'));
  assert.notEqual(await page.locator('#batch-body select').first().inputValue(), '');
  assert.deepEqual(networkWrites, []);
  assert.deepEqual(pageErrors, []);
  await context.close();
});
