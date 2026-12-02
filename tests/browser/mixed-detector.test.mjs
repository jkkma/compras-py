import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { rawTitlePrediction, suggest } from '../../site/inference.mjs';
import {
  loadMixedDetector, loadMixedTitleModel, mixedBasketFeatures, predictMixedBasket,
} from '../../site/mixed-detector.mjs';

const asset = name => new URL(`../../site/assets/${name}`, import.meta.url);
const manifest = JSON.parse(await readFile(asset('item-manifest.json'), 'utf8'));
const fetchImpl = async url => new Response(await readFile(asset(url.pathname.split('/').at(-1))));
const detector = await loadMixedDetector(manifest, { fetchImpl });
const titleModel = await loadMixedTitleModel(manifest, { fetchImpl });
const item = (code, confidence) => ({ index: detector.itemClasses.indexOf(code), confidence, usable: true });
const syntheticTitle = (probabilities, hasFeatures = true) => ({
  classes: titleModel.classes,
  policySha256: titleModel.policy_sha256,
  probabilities,
  hasFeatures,
});
const uniform = syntheticTitle(Array(10).fill(0.1));

test('the frozen title loader checks the pinned bytes and supplies raw probabilities even for abstentions', async () => {
  for (const title of ['', '\u0085 ', '💧']) {
    const prediction = rawTitlePrediction(titleModel, title);
    assert.equal(prediction.hasFeatures, false);
    assert.equal(prediction.probabilities.length, 10);
    assert.ok(Math.abs(prediction.probabilities.reduce((sum, value) => sum + value, 0) - 1) < 1e-15);
    assert.equal(suggest(titleModel, title).status, 'review');
    assert.deepEqual(suggest(titleModel, title).alternatives, []);
  }
  const frozen = rawTitlePrediction(titleModel, 'Adquisición de combustibles, aceites y lubricantes');
  assert.equal(frozen.hasFeatures, true);
  assert.deepEqual(frozen.classes.slice(0, 2), ['15000000', '25000000']);
  assert.equal(frozen.classes.at(-1), 'MANUAL_REVIEW');

  const mismatched = structuredClone(manifest);
  mismatched.provenance.titleBrowserAsset.sha256 = 'a'.repeat(64);
  await assert.rejects(loadMixedTitleModel(mismatched, { fetchImpl }), /title dependency/i);
  const packed = await readFile(asset(manifest.provenance.titleBrowserAsset.path));
  packed[3] ^= 1;
  await assert.rejects(loadMixedTitleModel(manifest, { fetchImpl: async () => new Response(packed) }), /SHA-256 mismatch/i);
});

test('mixed features retain opposing title and item tie orders and count every recorded slot', () => {
  const tied = [item('25000000', 0.5), item('15000000', 0.75)];
  const { features, usableItems } = mixedBasketFeatures(detector, uniform, tied);
  const feature = name => features[detector.featureOrder.indexOf(name)];
  assert.equal(usableItems, 2);
  assert.equal(feature('title_top_90000000'), 1);
  assert.equal(feature('modal_class_15000000'), 1);
  assert.equal(feature('title_agrees_with_mode_probability'), 0.1);
  assert.equal(feature('mean_item_confidence'), 0.625);
  assert.equal(feature('mean_modal_item_confidence'), 0.75);
  assert.equal(feature('title_eligible'), 1);
  assert.equal(feature('modal_share'), 0.5);
  assert.equal(feature('runner_up_share'), 0.5);
  assert.equal(feature('same_segment_probability'), 0.5);
  assert.equal(feature('predicted_entropy'), Math.log(2));

  const absent = { ...uniform, hasFeatures: false };
  const partial = [item('90000000', 0.5), { usable: false, index: 255, confidence: -1 }];
  const ab = mixedBasketFeatures(detector, absent, partial).features;
  assert.equal(ab[detector.featureOrder.indexOf('usable_share')], 0.5);
  assert.equal(ab[detector.featureOrder.indexOf('title_agrees_with_mode_probability')], 0.1);
  assert.equal(ab[detector.featureOrder.indexOf('title_best_share')], 0);
  assert.deepEqual(predictMixedBasket(detector, absent, partial), { score: 0, alert: false, usableItems: 1 });
  assert.deepEqual(predictMixedBasket(detector, absent, []), { score: 0, alert: false, usableItems: 0 });
  assert.throws(() => predictMixedBasket(detector, { ...uniform, policySha256: '' }, tied), /frozen v3 title/i);
});

test('mixed scores and inclusive split and alert boundaries match the frozen trees', () => {
  // Reference scores are from the frozen Python detector on these synthetic baskets.
  const thirteen = [
    ...Array(8).fill(item('15000000', 0.9)), ...Array(5).fill(item('25000000', 0.7)),
  ];
  const countSplit = predictMixedBasket(detector, uniform, thirteen);
  assert.ok(Math.abs(countSplit.score - 0.392125717463737) < 1e-14);
  assert.equal(countSplit.alert, false);

  const otherWins = syntheticTitle([...Array(9).fill(0.02), 0.82]);
  const varied = Array.from({ length: 10 }, (_, index) => ({ index, confidence: 0.93, usable: true }));
  const expectedAlert = predictMixedBasket(detector, otherWins, varied);
  assert.ok(Math.abs(expectedAlert.score - 0.9330943876214405) < 1e-14);
  assert.equal(expectedAlert.alert, true);

  const threshold = manifest.thresholds.mixed;
  const baselineLogit = Math.log(threshold / (1 - threshold));
  const exact = predictMixedBasket({ ...detector, trees: [], baselineLogit }, uniform, varied);
  assert.equal(exact.score, threshold);
  assert.equal(exact.alert, true);
});

test('mixed artifact rejects a wrong feature order, dependency, and invalid tree links', async () => {
  const wrongDependency = structuredClone(manifest);
  wrongDependency.assets.desc.sha256 = 'a'.repeat(64);
  await assert.rejects(loadMixedDetector(wrongDependency, { fetchImpl }), /metadata is inconsistent/i);

  const source = JSON.parse(gunzipSync(await readFile(asset(manifest.assets.mixed.path))));
  for (const mutate of [data => data.feature_order.reverse(), data => { data.trees[0][0][2] = 0; }]) {
    const data = structuredClone(source);
    mutate(data);
    const packed = Buffer.from(JSON.stringify(data));
    const adjusted = structuredClone(manifest);
    adjusted.assets.mixed.decodedSha256 = createHash('sha256').update(packed).digest('hex');
    await assert.rejects(loadMixedDetector(adjusted, { fetchImpl: async () => new Response(packed) }), /metadata is inconsistent/i);
  }
});
