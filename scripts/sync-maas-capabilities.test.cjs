const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalize, synchronize } = require('./sync-maas-capabilities.cjs');

test('only publishes documented capability fields, never internal notes or pricing', () => {
  const result = normalize({ model_id: 'vendor/model', name: { zh: '模型', en: 'Model' }, task_type: 'video', internal_notes: 'private', pricing: { price: 999 },
    parameters: [{ key: 'duration', label: { zh: '时长' }, type: 'select', required: true, options: [{ value: 5 }, { value: 10 }], min: 1, api_key: 'secret' }] });
  assert.equal(result.name, '模型'); assert.deepEqual(result.parameters[0].options, [5, 10]);
  assert.equal(result.parameters[0].required, true);
  assert.equal(result.sourceUrl, 'https://maas-fat.akool.io/api/v1/models/detail?model_id=vendor%2Fmodel');
  assert.doesNotMatch(JSON.stringify(result), /private|pricing|api_key|secret/);
  assert.deepEqual(normalize({ model_id: 'empty', parameters: null }).parameters, []);
});

test('synchronizes every catalog page and detail without losing exact model identity', async () => {
  const ids = Array.from({ length: 101 }, (_, i) => `model/${i}`), calls = [];
  const result = await synchronize(async address => {
    const url = new URL(address); calls.push(url);
    if (url.pathname.endsWith('/detail')) return { model_id: url.searchParams.get('model_id'), parameters: [] };
    const skip = Number(url.searchParams.get('skip')); return { total: ids.length, items: ids.slice(skip, skip + 100).map(model_id => ({ model_id })) };
  });
  assert.equal(Object.keys(result.models).length, 101); assert.equal(calls.length, 103);
  assert.equal(result.models['model/100'].modelId, 'model/100'); assert.ok(Date.parse(result.syncedAt));
});

test('rejects partial snapshots, duplicates and mismatched detail identities', async () => {
  await assert.rejects(synchronize(async () => ({ total: 2, items: [{ model_id: 'one' }, { model_id: 'one' }] })), /Duplicate or missing/);
  await assert.rejects(synchronize(async url => url.includes('/detail') ? { model_id: 'different' } : { total: 1, items: [{ model_id: 'one' }] }), /identity mismatch/);
  await assert.rejects(synchronize(async () => ({ total: 1, items: [] })), /incomplete/);
});
