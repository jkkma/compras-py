import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { auditCodedBasket, categoryNames } from '../../site/coded-audit.mjs';

const fixtures = JSON.parse(await readFile(new URL('../fixtures/coded-audit.json', import.meta.url), 'utf8'));

function assertSubset(expected, actual, path = '') {
  if (expected && typeof expected === 'object' && !Array.isArray(expected) && Object.keys(expected).length) {
    for (const [key, value] of Object.entries(expected)) {
      const field = path ? `${path}.${key}` : key;
      assert.ok(Object.hasOwn(actual, key), field);
      assertSubset(value, actual[key], field);
    }
  } else {
    assert.deepEqual(actual, expected, path);
  }
}

for (const { name, header, items, expected } of fixtures) {
  test(name, () => {
    const result = auditCodedBasket(header, items);
    assertSubset(expected, result);
    assert.deepEqual(structuredClone(result), result);
  });
}

test('counts separate a unique non-majority plurality, minority, and absent segment', () => {
  const items = ['50', '50', '51', '52'].map(classificationId => ({
    classificationId, classificationScheme: 'catalogoNivel5DNCP',
  }));
  for (const [archiveCode, position] of [
    ['50000000', 'unique_plurality_no_majority'],
    ['51000000', 'minority'],
    ['53000000', 'archive_segment_absent'],
  ]) {
    assert.equal(auditCodedBasket({ archiveCode }, items).archivePosition, position);
  }
  const homogeneous = auditCodedBasket({ archiveCode: '51000000' }, items.slice(0, 2));
  assert.equal(homogeneous.mixed, 'homogeneous');
  assert.ok(homogeneous.flags.homogeneousDisagreement);
});

test('maps pinned source labels and preserves unmapped headers and item codes', () => {
  const item = { classificationId: '99abc', classificationScheme: 'catalogoNivel5DNCP' };
  const conflict = { archiveCode: '50000000', archiveDetail: 'Productos Alimenticios' };
  const unknownType = { archiveDetail: 'Otro - Alimentos Bebidas y Tabaco' };
  const displayLabelOnly = { archiveDetail: 'Food, beverages and tobacco' };
  for (const auditHeader of [conflict, unknownType, displayLabelOnly]) {
    const result = auditCodedBasket(auditHeader, [item]);
    assert.equal(result.archivePosition, 'unmapped_or_missing_archive_code');
    assert.deepEqual(result.segmentNames, { 99000000: { es: '99000000', en: '99000000' } });
  }
  assert.deepEqual(categoryNames('14'), { es: 'Productos Alimenticios', en: 'Food products' });
  assert.equal(categoryNames('99000000'), null);
});
