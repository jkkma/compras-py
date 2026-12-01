import assert from 'node:assert/strict';
import axe from 'axe-core';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';

const url = process.env.DEMO_URL || 'http://127.0.0.1:8000/';
const chromiumPath = process.env.CHROMIUM_PATH || undefined;
const modelRoute = '**/assets/model.f16.bin.gz';

async function ready(page) {
  await page.goto(url);
  await page.getByText(/Model available|Modelo disponible/).waitFor();
  await page.locator('#single-result .tender-source a').first().waitFor();
}

async function injectAxe(page) {
  if (!(await page.evaluate(() => Boolean(window.axe)))) {
    await page.addScriptTag({ content: axe.source });
  }
}

async function assertAxeClean(page, state) {
  await injectAxe(page);
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document);
    return result.violations.map(({ id, impact, help, nodes }) => ({
      id,
      impact,
      help,
      targets: nodes.map(node => node.target),
    }));
  });
  assert.deepEqual(violations, [], `axe violations in ${state}: ${JSON.stringify(violations)}`);
}

function rgb(color) {
  const match = color.match(/^rgba?\(([^)]+)\)$/);
  assert.ok(match, `expected a computed RGB color, got ${color}`);
  const channels = match[1].split(',').map(part => Number.parseFloat(part.trim()));
  return channels.slice(0, 3).map(value => value / 255);
}

function luminance(color) {
  const [r, g, b] = rgb(color).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(left, right) {
  const values = [luminance(left), luminance(right)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test('static metadata identifies the Spanish demo and canonical Pages URL', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const response = await page.request.get(url);
  assert.equal(response.status(), 200);
  const metadata = await page.evaluate(markup => {
    const document = new DOMParser().parseFromString(markup, 'text/html');
    const content = selector => document.querySelector(selector)?.content ?? '';
    return {
      language: document.documentElement.lang,
      title: document.title.replace(/\s+/g, ' ').trim(),
      description: content('meta[name="description"]'),
      canonical: document.querySelector('link[rel="canonical"]')?.href ?? '',
      openGraph: {
        title: content('meta[property="og:title"]'),
        description: content('meta[property="og:description"]'),
        type: content('meta[property="og:type"]'),
        url: content('meta[property="og:url"]'),
        image: content('meta[property="og:image"]'),
      },
    };
  }, await response.text());
  assert.equal(metadata.language, 'es');
  assert.match(metadata.title, /^compras-py · Revisión de categorías$/);
  assert.match(metadata.description, /licitaciones públicas de Paraguay/);
  assert.equal(metadata.canonical, 'https://jkkma.github.io/compras-py/');
  assert.equal(metadata.openGraph.title, metadata.title);
  assert.ok(metadata.openGraph.description.length > 20);
  assert.equal(metadata.openGraph.type, 'website');
  assert.equal(metadata.openGraph.url, metadata.canonical);
  assert.equal(metadata.openGraph.image, 'https://jkkma.github.io/compras-py/assets/reviewer.png');
});

test('no-JavaScript visitors get a clear requirement without a false loading state', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const context = await browser.newContext({ javaScriptEnabled: false });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(url);
  const note = page.locator('.no-js-note');
  assert.equal(await note.isVisible(), true);
  assert.match(await note.innerText(), /JavaScript/i);
  assert.equal(await page.locator('#model-status').isVisible(), false);
  assert.equal(await page.locator('.workspace').isVisible(), false);
  assert.equal(await page.locator('#analyze').isDisabled(), true);
  assert.match(await page.locator('h1').innerText(), /categorías|categories/i);
});

test('a failed model request can be retried successfully', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  const modelRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(modelRoute, async route => {
    modelRequests.push(route.request().url());
    if (modelRequests.length === 1) {
      await route.fulfill({ status: 503, contentType: 'text/plain', body: 'temporary model outage' });
    } else {
      await route.continue();
    }
  });
  await page.goto(url);
  const retry = page.locator('#retry-model');
  await retry.waitFor({ state: 'visible' });
  assert.match(await page.locator('#model-status').innerText(), /Model unavailable|Modelo no disponible/);
  assert.equal(await page.locator('#analyze').isDisabled(), true);
  await page.locator('#tab-batch').click();
  await page.locator('#csv-file').setInputFiles({
    name: 'queued-during-outage.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title,id\r\nRETRY-QUEUED-TITLE,503-retry\r\n'),
  });
  assert.match(await page.locator('#batch-message').innerText(), /en espera/i);
  assert.equal(await page.locator('#batch-body tr').count(), 0);
  await assertAxeClean(page, 'model unavailable');

  await retry.click();
  await page.getByText(/Model available|Modelo disponible/).waitFor();
  await page.waitForFunction(() => document.querySelector('#batch-body').innerText.includes('RETRY-QUEUED-TITLE'));
  assert.equal(modelRequests.length, 2);
  assert.equal(await retry.isVisible(), false);
  assert.equal(await page.locator('#analyze').isEnabled(), true);
  assert.equal(await page.locator('#batch-body tr').count(), 1);
  assert.equal(await page.locator('#batch-body tr [lang="es"]').first().innerText(), 'RETRY-QUEUED-TITLE');
  assert.equal(await page.locator('#batch-body tr [lang="es"]').first().getAttribute('lang'), 'es');
  assert.deepEqual(errors, []);
});

test('mobile results receive focus and stay usable at 320 and 390 CSS pixels', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await ready(page);

  for (const [width, title] of [
    [320, 'Construcción de pabellón hospitalario'],
    [390, 'Adquisición de insumos varios'],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('#tab-single').click();
    if (await page.locator('#custom-title').isVisible()) await page.locator('#custom-title').click();
    await page.locator('#title-input').fill(title);
    await page.locator('#analyze').click();
    const heading = page.locator('#single-result h3');
    await heading.waitFor();
    await page.waitForFunction(() => document.activeElement.matches('#single-result h3'));
    assert.equal(await heading.isVisible(), true, `result heading should be visible at ${width}px`);
    assert.equal(await heading.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    }), true, `focused result heading should be inside the viewport at ${width}px`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `page should not overflow at ${width}px`);
  }

  await page.locator('#language-en').click();
  await page.locator('#tab-batch').click();
  await page.locator('#csv-file').setInputFiles({
    name: 'mobile-row.csv', mimeType: 'text/csv',
    buffer: Buffer.from('title,id\r\nAdquisición de combustibles y lubricantes,visible-row\r\n'),
  });
  const row = page.locator('#batch-body tr').first();
  await row.waitFor();
  const decision = row.locator('select');
  const selectedCode = await decision.locator('option').nth(1).getAttribute('value');
  await decision.selectOption(selectedCode);
  assert.equal(await row.locator('[lang="es"]').first().innerText(), 'Adquisición de combustibles y lubricantes');
  assert.equal(await row.locator('[lang="es"]').first().getAttribute('lang'), 'es');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await decision.scrollIntoViewIfNeeded();
    assert.equal(await decision.isVisible(), true, `row decision should be visible at ${width}px`);
    assert.equal(await row.locator('.mobile-cell-label').nth(2).innerText(), 'Review decision');
    assert.equal(await row.locator('.mobile-cell-label').nth(2).isVisible(), true);
    assert.equal(await decision.inputValue(), selectedCode, `row decision should persist at ${width}px`);
    assert.equal(await decision.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth;
    }), true, `row decision should fit the viewport at ${width}px`);
  }
});

test('axe, focus contrast, enlarged text, and reduced motion pass at key states', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await ready(page);
  await assertAxeClean(page, 'loaded single-title reviewer');

  await page.locator('#custom-title').click();
  await page.locator('#title-input').fill('Adquisición de agua mineral');
  await page.locator('#analyze').click();
  await page.locator('#single-result input[type="radio"]').first().waitFor();
  await assertAxeClean(page, 'single-title results');

  await page.locator('#tab-batch').click();
  await page.locator('#csv-file').setInputFiles({
    name: 'axe-check.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title,id\r\nAdquisición de combustibles y lubricantes,1\r\nConstrucción de pabellón hospitalario,2\r\n'),
  });
  await page.locator('#batch-body tr').nth(1).waitFor();
  await assertAxeClean(page, 'batch results');

  await page.locator('#tab-single').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'tab-batch');
  const focusStyle = await page.locator('#tab-batch').evaluate(element => {
    const style = getComputedStyle(element);
    let parent = element.parentElement;
    let background = 'rgb(255, 255, 255)';
    while (parent) {
      const candidate = getComputedStyle(parent).backgroundColor;
      if (candidate !== 'rgba(0, 0, 0, 0)' && candidate !== 'transparent') {
        background = candidate;
        break;
      }
      parent = parent.parentElement;
    }
    return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, outlineColor: style.outlineColor, background };
  });
  assert.notEqual(focusStyle.outlineStyle, 'none');
  assert.ok(Number.parseFloat(focusStyle.outlineWidth) >= 2, `focus outline should be at least 2px: ${focusStyle.outlineWidth}`);
  assert.ok(contrastRatio(focusStyle.outlineColor, focusStyle.background) >= 3, `focus ring contrast should be at least 3:1: ${JSON.stringify(focusStyle)}`);

  await page.setViewportSize({ width: 320, height: 844 });
  const introText = page.locator('.model-intro p').first();
  const baselineFontSize = Number.parseFloat(await introText.evaluate(element => getComputedStyle(element).fontSize));
  await page.addStyleTag({ content: ':root { font-size: 200% !important; } body { letter-spacing: .12em !important; word-spacing: .16em !important; line-height: 1.5 !important; } p { margin-bottom: 2em !important; }' });
  const enlargedFontSize = Number.parseFloat(await introText.evaluate(element => getComputedStyle(element).fontSize));
  assert.ok(enlargedFontSize >= baselineFontSize * 1.8, `relative text should grow with the root size: ${baselineFontSize}px -> ${enlargedFontSize}px`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'enlarged and spaced text should reflow at 320px');
  assert.equal(await page.locator('#export-csv').isVisible(), true, 'batch export remains visible with enlarged text');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'auto');
  const motion = await page.evaluate(() => {
    const toMilliseconds = value => value.trim().endsWith('ms') ? Number.parseFloat(value) : Number.parseFloat(value) * 1000;
    return [...document.querySelectorAll('body *')].filter(element => {
      if (!element.getClientRects().length) return false;
      const style = getComputedStyle(element);
      const animationDuration = Math.max(...style.animationDuration.split(',').map(toMilliseconds));
      const transitionDuration = Math.max(...style.transitionDuration.split(',').map(toMilliseconds));
      return (style.animationName !== 'none' && animationDuration > 1)
        || (style.transitionProperty.split(',').some(property => ['transform', 'translate', 'scale'].includes(property.trim())) && transitionDuration > 1);
    }).map(element => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}`);
  });
  assert.deepEqual(motion, [], `reduced-motion mode should disable animation and transform transitions`);
});

test('batch rendering waits until its panel is shown and preserves two decisions for export', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await ready(page);
  await page.locator('#tab-batch').click();
  const upload = page.locator('#csv-file');
  await upload.setInputFiles({
    name: 'two-rows.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title,id\r\nAdquisición de combustibles y lubricantes,001\r\nConstrucción de pabellón hospitalario,002\r\n'),
  });
  const rows = page.locator('#batch-body tr');
  await rows.nth(1).waitFor();
  const firstDecision = rows.nth(0).locator('select');
  const firstCode = await firstDecision.locator('option').nth(1).getAttribute('value');
  await firstDecision.selectOption(firstCode);
  await rows.nth(1).locator('select').selectOption('other');
  const note = rows.nth(1).locator('input.other-input');
  await note.fill('Consultar el pliego.');

  await page.evaluate(() => {
    window.__hiddenBatchMutations = 0;
    new MutationObserver(records => { window.__hiddenBatchMutations += records.length; })
      .observe(document.querySelector('#batch-body'), { childList: true, subtree: true, attributes: true, characterData: true });
  });
  await page.locator('#tab-single').click();
  await page.locator('#language-en').click();
  await page.waitForTimeout(30);
  assert.equal(await page.evaluate(() => window.__hiddenBatchMutations), 0, 'hidden batch rows should not be rebuilt during a language switch');

  await page.locator('#tab-batch').click();
  await page.waitForFunction(() => document.querySelector('#batch-body')?.innerText.includes('Source row 2'));
  assert.equal(await rows.nth(0).locator('select').inputValue(), firstCode);
  assert.equal(await rows.nth(1).locator('select').inputValue(), 'other');
  assert.equal(await rows.nth(1).locator('input.other-input').inputValue(), 'Consultar el pliego.');
  assert.equal(await rows.nth(0).locator('.tender-source a').first().locator('[lang="es"]').getAttribute('lang'), 'es');
  assert.equal(await rows.nth(1).locator('.tender-source a').first().locator('[lang="es"]').getAttribute('lang'), 'es');

  await upload.setInputFiles({ name: 'invalid.csv', mimeType: 'text/csv', buffer: Buffer.from('otra\nSin título\n') });
  await page.waitForFunction(() => document.querySelector('#batch-message').classList.contains('error'));
  assert.match(await page.locator('#batch-message').innerText(), /previous review has been preserved/);
  assert.equal(await rows.nth(0).locator('select').inputValue(), firstCode);
  assert.equal(await rows.nth(1).locator('select').inputValue(), 'other');
  assert.equal(await rows.nth(1).locator('input.other-input').inputValue(), 'Consultar el pliego.');

  const downloadEvent = page.waitForEvent('download');
  await page.locator('#export-csv').click();
  const output = await readFile(await (await downloadEvent).path(), 'utf8');
  assert.match(output, /"category_selected","\d{8}","[^"]+"/);
  assert.match(output, /"none_manual_review","","Consultar el pliego\."/);
  assert.match(output, /"2","001"\r?\n/);
  assert.match(output, /"3","002"\r?\n/);
});

test('a slower older upload cannot replace the latest CSV', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const original = Blob.prototype.arrayBuffer;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    window.__slowUploadStarted = false;
    window.__releaseSlowUpload = () => release();
    Blob.prototype.arrayBuffer = function () {
      if (this instanceof File && this.name === 'slow.csv') {
        window.__slowUploadStarted = true;
        return gate.then(() => original.call(this));
      }
      return original.call(this);
    };
  });
  await ready(page);
  await page.locator('#tab-batch').click();
  const upload = page.locator('#csv-file');
  await upload.setInputFiles({
    name: 'slow.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title,id\r\nSTALE-SLOW-TITLE,old\r\n'),
  });
  await page.waitForFunction(() => window.__slowUploadStarted);
  await upload.setInputFiles({
    name: 'latest.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('title,id\r\nLATEST-TITLE-ONE,new-1\r\nLATEST-TITLE-TWO,new-2\r\n'),
  });
  await page.waitForFunction(() => document.querySelectorAll('#batch-body tr').length === 2
    && document.querySelector('#batch-body').innerText.includes('LATEST-TITLE-ONE'));
  await page.evaluate(() => window.__releaseSlowUpload());
  await page.waitForTimeout(30);
  assert.equal(await page.locator('#batch-body tr').count(), 2);
  assert.match(await page.locator('#batch-body').innerText(), /LATEST-TITLE-ONE/);
  assert.match(await page.locator('#batch-body').innerText(), /LATEST-TITLE-TWO/);
  assert.doesNotMatch(await page.locator('#batch-body').innerText(), /STALE-SLOW-TITLE/);
});

test('all 100 batch rows retain endpoint IDs and decisions in the export', async (t) => {
  const browser = await chromium.launch({ executablePath: chromiumPath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await ready(page);
  await page.locator('#tab-batch').click();
  const records = ['title,id', ...Array.from({ length: 100 }, (_unused, index) =>
    `${index === 99 ? 'Construcción de pabellón hospitalario' : 'Adquisición de combustibles y lubricantes'},${index === 0 ? 'first-001' : `row-${String(index + 1).padStart(3, '0')}`}`)];
  await page.locator('#csv-file').setInputFiles({
    name: 'hundred-rows.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`${records.join('\r\n')}\r\n`),
  });
  const rows = page.locator('#batch-body tr');
  await page.waitForFunction(() => document.querySelectorAll('#batch-body tr').length === 100);
  assert.match(await rows.first().innerText(), /Fila de origen 2 · ID first-001/);
  assert.match(await rows.last().innerText(), /Fila de origen 101 · ID row-100/);

  const firstDecision = rows.first().locator('select');
  const firstCode = await firstDecision.locator('option').nth(1).getAttribute('value');
  await firstDecision.selectOption(firstCode);
  await rows.last().locator('select').selectOption('other');
  await rows.last().locator('input.other-input').fill('Verificar ID 100.');

  await page.locator('#tab-single').click();
  await page.locator('#language-en').click();
  await page.locator('#tab-batch').click();
  await page.waitForFunction(() => document.querySelectorAll('#batch-body tr').length === 100
    && document.querySelector('#batch-body').innerText.includes('Source row 101'));
  assert.equal(await rows.first().locator('select').inputValue(), firstCode);
  assert.equal(await rows.last().locator('select').inputValue(), 'other');
  assert.equal(await rows.last().locator('input.other-input').inputValue(), 'Verificar ID 100.');

  const downloadEvent = page.waitForEvent('download');
  await page.locator('#export-csv').click();
  const output = await readFile(await (await downloadEvent).path(), 'utf8');
  assert.match(output, /"2","first-001"\r?\n/);
  assert.match(output, /"101","row-100"\r?\n/);
  assert.match(output, new RegExp(`"category_selected","${firstCode}","[^\"]+"`));
  assert.match(output, /"none_manual_review","","Verificar ID 100\."/);
});
