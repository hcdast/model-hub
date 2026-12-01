/** Preview by default. Copies verified per-character MiniMax prices; never generates media. */
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { prepare } = require('./prepare-maas-tts.cjs');
const { pickModelConfig } = require('../src/common/utils/model-contract');
const MODEL_ID = 'minimax/speech-2.8-hd/text-to-speech';

function replacement(source, target, legacyPriceUnit) {
  if (!source || source.provider !== 'minimax' || source.model_type !== 'tts') throw new Error('Select a direct MiniMax TTS source configuration');
  if (legacyPriceUnit && !['per-character', 'per-thousand-characters'].includes(legacyPriceUnit)) throw new Error('Invalid legacy price unit');
  const p = source.pricing || {};
  const characterMeter = p.usage_measure === 'characters' && p.usage_param && source.params?.[p.usage_param]?.type === 'string';
  if (!characterMeter && (!legacyPriceUnit || Object.keys(p).length || source.params?.text?.type !== 'string')) throw new Error('Original per-character billing is not explicit; refusing to copy prices without a confirmed legacy unit');
  if (characterMeter && legacyPriceUnit === 'per-thousand-characters') throw new Error('Source already declares per-character billing; refusing to divide it again');
  if (p.tier_param || p.tier_rules?.length || Object.keys(source.unit_price_map || {}).some(k => k !== 'default')) throw new Error('Tiered prices require an explicit migration; refusing to flatten them');
  if (target?.draft) throw new Error('Target has an unpublished draft; refusing to overwrite it');
  const prices = source.unit_price_map && JSON.parse(JSON.stringify(source.unit_price_map));
  if (!characterMeter && legacyPriceUnit === 'per-thousand-characters' && prices?.default) {
    for (const name of ['unit_credit', 'sale_unit_price', 'cost_unit_price', 'original_unit_credit']) {
      if (typeof prices.default[name] !== 'number') continue;
      // Shift the decimal exponent so a stored decimal price such as 0.03 becomes 0.00003.
      const [mantissa, exponent] = prices.default[name].toExponential().split('e');
      prices.default[name] = Number(`${mantissa}e${Number(exponent) - 3}`);
    }
  }
  const { contract, ready } = prepare(prices);
  if (!ready) throw new Error('Original verified price is missing');
  return { ...pickModelConfig(target || {}), ...contract, disabled: false };
}

async function migrate(db, { sourceId, apply = false, backupFile, legacyPriceUnit } = {}) {
  const coll = db.collection('model_configs');
  const all = await coll.find({ model_type: 'tts', provider: 'minimax' }).toArray();
  const exact = all.filter(m => /^minimax\/speech-2\.8-hd\/(?:tts|text-to-speech)$/.test(m.model_id));
  const choices = sourceId ? all.filter(m => String(m._id) === sourceId) : exact.length ? exact : all;
  if (choices.length !== 1) throw new Error('Choose exactly one original MiniMax TTS configuration with --source-config-id');
  const source = choices[0];
  const targets = await coll.find({ model_id: MODEL_ID, provider: 'akool-maas', model_type: 'tts' }).toArray();
  if (targets.length > 1) throw new Error('Duplicate MaaS HD configurations must be resolved first');
  const target = targets[0], desired = replacement(source, target, legacyPriceUnit);
  const runtime = await db.collection('provider_runtime_configs').findOne({ provider_name: 'akool-maas' });
  const ready = !!runtime && runtime.enabled !== false && !!runtime.base_url;
  const unchanged = !!target && isDeepStrictEqual(pickModelConfig(target), desired);
  const report = { sourceConfigId: String(source._id), targetConfigId: target && String(target._id), modelId: MODEL_ID,
    provider: 'akool-maas', perCharacterCredit: desired.unit_price_map.default.unit_credit, legacyPriceUnit, runtimeReady: ready,
    action: unchanged ? 'unchanged' : target ? 'update' : 'insert', applied: false };
  if (!apply || unchanged) return report;
  if (!ready) throw new Error('MaaS runtime must be enabled with base_url before applying');
  if (!backupFile) throw new Error('Applying requires a new --backup file');
  fs.writeFileSync(backupFile, JSON.stringify({ source, target: target || null }, null, 2) + '\n', { flag: 'wx' });
  // Recheck source and runtime after the backup, before any write.
  const currentSource = await coll.findOne({ _id: source._id });
  const currentRuntime = await db.collection('provider_runtime_configs').findOne({ _id: runtime._id });
  if (!isDeepStrictEqual(source, currentSource) || !isDeepStrictEqual(runtime, currentRuntime)) throw new Error('Source or provider changed; rerun preview');
  const now = Date.now();
  if (target) {
    const result = await coll.updateOne({ _id: target._id, revision: target.revision ?? { $exists: false }, update_time: target.update_time ?? { $exists: false }, draft: null },
      { $set: { ...desired, update_time: now }, $inc: { revision: 1 },
        $push: { history: { $each: [{ revision: target.revision || 0, config: pickModelConfig(target), saved_at: now }], $slice: -20 } } });
    if (result.modifiedCount !== 1) throw new Error('Target changed concurrently; rerun preview');
  } else {
    const result = await coll.insertOne({ ...desired, revision: 1, draft_revision: 0, history: [], create_time: now, update_time: now });
    report.targetConfigId = String(result.insertedId);
  }
  const stored = await coll.findOne({ _id: target?._id || new (require('mongoose').Types.ObjectId)(report.targetConfigId) });
  if (!isDeepStrictEqual(pickModelConfig(stored), desired)) throw new Error('Stored configuration did not match the preview');
  if (!isDeepStrictEqual(await coll.findOne({ _id: source._id }), source)) throw new Error('Original configuration changed during migration');
  return { ...report, applied: true };
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const { Logger } = require('@nestjs/common'); Logger.overrideLogger(false);
  const mongoose = require('mongoose');
  const args = process.argv.slice(2), value = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  (async () => {
    const cfg = await require('../src/config/nacos-config.loader').loadAppConfig();
    // Match DatabaseModule exactly; an unrelated MONGODB_URI in .env must not redirect this migration.
    const connection = await mongoose.createConnection(cfg.mongodb.uri, { serverSelectionTimeoutMS: 10000, connectTimeoutMS: 5000, socketTimeoutMS: 10000 }).asPromise();
    try { console.log(JSON.stringify(await migrate(connection.db, { sourceId: value('--source-config-id'), apply: args.includes('--apply'), backupFile: value('--backup'), legacyPriceUnit: value('--legacy-price-unit') }), null, 2)); }
    finally { await connection.close(); }
  })().catch(e => { console.error(String(e.message).replace(/mongodb(?:\+srv)?:\/\/[^\s]+/g, '[redacted-uri]')); process.exitCode = 1; });
}
module.exports = { replacement, migrate };
