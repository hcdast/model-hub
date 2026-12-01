const { test } = require('node:test');
const assert = require('node:assert/strict');
const { replacement } = require('./migrate-maas-tts.cjs');
const source = () => ({ provider: 'minimax', model_type: 'tts', model_id: 'minimax/tts', params: { text: { type: 'string' } },
  unit_price_map: { default: { unit_credit: 0.1, original_unit_credit: 0.1, sale_unit_price: 0.03, cost_unit_price: 0 } } });
test('legacy prices without a unit cannot be migrated by inference', () => {
  assert.throws(() => replacement(source()), /confirmed legacy unit/);
  assert.throws(() => replacement(source(), undefined, 'unknown'), /Invalid/);
});
test('an explicitly confirmed thousand-character legacy price is converted exactly once without changing the source', () => {
  const old = source(), before = JSON.stringify(old);
  const migrated = replacement(old, undefined, 'per-thousand-characters');
  assert.equal(migrated.unit_price_map.default.unit_credit, 0.0001);
  assert.equal(migrated.unit_price_map.default.sale_unit_price, 0.00003);
  assert.equal(migrated.unit_price_map.default.cost_unit_price, 0);
  assert.deepEqual(migrated.pricing, { usage_type: 'count', usage_param: 'text', usage_measure: 'characters' });
  assert.equal(JSON.stringify(old), before);
  const { estimateModelPrice } = require('../src/common/utils/model-pricing');
  assert.equal(estimateModelPrice(migrated, { text: '字'.repeat(1000) }).estimatedCost, 0.1);
  assert.equal(estimateModelPrice(migrated, { text: '字🌧' }).estimatedCost, 0.0002);
});
test('explicit per-character sources cannot be accidentally divided a second time or reinterpreted as another meter', () => {
  const old = { ...source(), pricing: { usage_type: 'count', usage_measure: 'characters', usage_param: 'text' } };
  assert.throws(() => replacement(old, undefined, 'per-thousand-characters'), /divide it again/);
  assert.equal(replacement(old).unit_price_map.default.unit_credit, 0.1);
  assert.throws(() => replacement({ ...source(), pricing: { usage_type: 'token' } }, undefined, 'per-thousand-characters'), /confirmed legacy unit/);
});
