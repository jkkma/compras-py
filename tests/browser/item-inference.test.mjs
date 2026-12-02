import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { fetchVerifiedAsset, loadItemModel, prepareItemContext, scorePreparedItem } from '../../site/item-inference.mjs';

const asset = name => new URL(`../../site/assets/${name}`, import.meta.url);
const manifest = JSON.parse(await readFile(asset('item-manifest.json'), 'utf8'));
const fixtures = JSON.parse(await readFile(new URL('../fixtures/item-scorer-synthetic.json', import.meta.url), 'utf8'));
const readAsset = url => readFile(asset(url.pathname.split('/').at(-1)));
const fetchImpl = async url => new Response(await readAsset(url));
const decodedFetch = async url => new Response(gunzipSync(await readAsset(url)), {
  headers: { 'Content-Encoding': 'gzip' },
});
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('frozen item fixtures preserve rank, Float32 confidence, and usable status', async () => {
  const routes = ['desc', 'context'];
  const models = await Promise.all(routes.map(route => loadItemModel(manifest, route, { fetchImpl })));
  for (const [index, route] of routes.entries()) {
    const model = models[index];
    assert.equal(model.threshold, manifest.thresholds[route]);
    for (const { id, description, tender, [route]: expected } of fixtures) {
      const { title, buyer_id, buyer_name, proc_id, proc_name } = tender;
      const context = prepareItemContext(model, {
        title, buyerId: buyer_id, buyerName: buyer_name, procId: proc_id, procName: proc_name,
      });
      const actual = scorePreparedItem(model, description, context);
      assert.equal(actual.usable, expected.usable, id);
      assert.equal(actual.index, model.classes.indexOf(expected.codes[0]), id);
      assert.deepEqual(actual.alternatives.map(({ code }) => code), expected.codes, id);
      assert.equal(actual.confidence, Math.fround(actual.confidence), id);
      assert.ok(Math.abs(actual.confidence - expected.confidence) < 2e-7, id);
      assert.equal(actual.confidence, actual.alternatives[0].score, id);
      assert.deepEqual(actual.alternatives.map(({ score }) => score).sort((a, b) => b - a),
        actual.alternatives.map(({ score }) => score));
    }
  }
  const tied = scorePreparedItem({ ...models[0], bias: new Float32Array(manifest.classes.length) }, '');
  assert.equal(tied.usable, false);
  assert.deepEqual(tied.alternatives.map(({ code }) => code), manifest.classes.slice(0, 3));
});

test('both gzip transport forms load the same model and downloaded bytes are verified', async () => {
  const [packed, decoded] = await Promise.all([
    loadItemModel(manifest, 'desc', { fetchImpl }),
    loadItemModel(manifest, 'desc', { fetchImpl: decodedFetch }),
  ]);
  assert.deepEqual(scorePreparedItem(decoded, 'Tornillo de acero'), scorePreparedItem(packed, 'Tornillo de acero'));

  const raw = await readFile(asset(manifest.assets.desc.path));
  await assert.rejects(loadItemModel(manifest, 'desc', { fetchImpl: async () => new Response(raw.subarray(0, -1)) }), /byte size/i);
  raw[2] ^= 1;
  await assert.rejects(loadItemModel(manifest, 'desc', { fetchImpl: async () => new Response(raw) }), /SHA-256 mismatch/i);
  const badManifest = structuredClone(manifest);
  badManifest.assets.desc.decodedSha256 = 'a'.repeat(64);
  await assert.rejects(loadItemModel(badManifest, 'desc', { fetchImpl: decodedFetch }), /SHA-256 mismatch for the decoded desc asset/i);

  const parties = await fetchVerifiedAsset(manifest, 'parties', { fetchImpl });
  assert.equal(parties.byteLength, manifest.assets.parties.bytes);
});

test('item model rejects wrong policy, class order, header, length, and nonfinite coefficients', async () => {
  const badManifest = structuredClone(manifest);
  badManifest.thresholds.desc = 0.9;
  await assert.rejects(loadItemModel(badManifest, 'desc', { fetchImpl }), /policy/i);
  await assert.rejects(loadItemModel(manifest, 'title', { fetchImpl }), /unknown item model route/i);
  const wrongClasses = structuredClone(manifest);
  wrongClasses.classes.reverse();
  await assert.rejects(loadItemModel(wrongClasses, 'desc', { fetchImpl }), /metadata is inconsistent/i);

  const raw = gunzipSync(await readFile(asset(manifest.assets.desc.path)));
  const checkDecoded = async (body, error) => {
    const adjusted = structuredClone(manifest);
    adjusted.assets.desc.decodedSha256 = digest(body);
    await assert.rejects(loadItemModel(adjusted, 'desc', { fetchImpl: async () => new Response(body) }), error);
  };
  await checkDecoded(raw.subarray(0, 7), /header/i);
  await checkDecoded(raw.subarray(0, -1), /parameter size/i);
  raw.writeUInt16LE(0x7c00, raw.length - 2);
  await checkDecoded(raw, /non-finite parameter/i);
});
